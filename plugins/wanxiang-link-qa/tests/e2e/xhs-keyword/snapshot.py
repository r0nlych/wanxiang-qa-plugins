"""按 Git 对象隔离读取必要的源码，临时解析路径仅影响本轮 Node 进程。"""
import json, os, sys, re, subprocess, zipfile, tempfile, io
from pathlib import Path

root=Path.cwd()
app=root.parent/"worker3-app"
repo=root.parent/"worker3-app-skills"
script=Path(__file__).resolve().parent
rev=sys.argv[1]
dest=Path(sys.argv[2]).resolve()
if not re.fullmatch(r'[0-9a-f]{8,40}',rev) or not dest.is_relative_to((root/"reports").resolve()):
    raise ValueError("指定本地已有的技能提交号和本轮测试报告目录")
def git(*args):
    return subprocess.check_output(['git','--no-optional-locks','-C',str(repo),*args],timeout=20)
sha=git('rev-parse','--verify',rev+'^{commit}').decode().strip()
part="skills/browser/xhs/xhs-keyword"
selected=[part+'/skill.json',part+'/src',part+'/package.json','packages/xhs-shared/src',
          'packages/xhs-shared/package.json','packages/runtime/src','packages/runtime/package.json']
work=root/'tmp'
work.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=work,prefix='xhs-qa-') as tmp:
    base=Path(tmp)
    # 仅读取本地 Git 对象，不切分支，不把产品代码装进插件。
    archive=zipfile.ZipFile(io.BytesIO(git('archive','--format=zip',sha,*selected)))
    for entry in archive.infolist():
        if not entry.is_dir() and entry.filename.endswith(('.ts','package.json','skill.json')):
            archive.extract(entry,base)
    paths={'@/*':['src/*']}
    for name,folder in [('@worker3/xhs-shared','xhs-shared'),('@worker3/skill-runtime','runtime')]:
        package=base/'packages'/folder
        for key,value in json.loads((package/'package.json').read_text('utf8'))['exports'].items():
            if isinstance(value,str):
                paths[name+key[1:]]=[(package/value).as_posix()]
    for name in ['axios','cheerio','jszip','@worker3/browser-runtime']:
        for parent in [repo/part,repo/'packages/xhs-shared',app,repo]:
            dep=parent/'node_modules'/name
            if (dep/'package.json').exists():
                pkg=json.loads((dep/'package.json').read_text('utf8'))
                entry=pkg.get('exports',{}).get('.',{}) if isinstance(pkg.get('exports'),dict) else {}
                if isinstance(entry,dict):
                    entry=entry.get('import',entry.get('default'))
                if isinstance(entry,dict):
                    entry=entry.get('default')
                paths[name]=[(dep/(entry or pkg.get('main','index.js'))).resolve().as_posix()]
                break
    config=base/'qa.json'
    config.write_text(json.dumps({'compilerOptions':{'baseUrl':app.as_posix(),'paths':paths}}),encoding='utf8')
    env=dict(os.environ,TSX_TSCONFIG_PATH=str(config),TSX_DISABLE_CACHE='1',TEMP=tmp,TMP=tmp,TMPDIR=tmp)
    run=subprocess.run(['node','--import','tsx',str(script/'offline.ts'),str(base),sha,str(dest)],
                       cwd=app,env=env,timeout=75)
    sys.exit(run.returncode)
