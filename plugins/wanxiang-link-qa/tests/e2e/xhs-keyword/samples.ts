// 固定样本不带真实档案、客户或任务号。运行时才由获准的客户端提供浏览器。
export function sample(split = false) {
  return {
    keywords: ['手冲咖啡'],
    triggerWords: ['求链接', '多少钱', '哪里买', '求推荐', '请问', '想买'],
    targetCount: 1,
    ...(split
      ? { kws_no_type: '2', kws_no_comment: ['刷单', '兼职'], kws_no_name: ['旗舰店'] }
      : { kws_no_type: '1', kws_no: ['刷单', '兼职'] }),
    videoType: '0',
    publishFilter: '0',
    filterView: '0',
    sortOrder: '0',
    ip_list: [] as string[],
    is_average: false,
    platform: '2',
    user_activity_time: { active: '0', active_num: '0' },
    isRepeat: true,
  };
}
// 过滤夹具只能在本地使用。两种屏蔽模式共用原始字段，以便检查非活动页是否被剔除。
export const filters = {
  triggerWords: ['多少钱', '求链接', '哪里买'],
  kws_no: ['广告', '同行'],
  kws_no_name: ['旗舰店'],
  kws_no_comment: ['刷单'],
  ip_list: ['北京', '广东'],
};
export const comments = [
  ['1', '小林', '多少钱，求链接', '广东省广州市', true],
  ['1', '小张', '求链接', '浙江', false],
  ['1', '同行小李', '哪里买', '北京', false],
  ['1', '小李', '广告，多少钱', '广东', false],
  ['1', '读者', '好漂亮', '北京', false],
  ['1', '路人', '多少钱', '', false],
  ['2', '咖啡旗舰店', '多少钱', '北京', false],
  ['2', '小张', '刷单，求链接', '北京', false],
  ['2', '普通用户', '旗舰店哪里买', '北京', true],
  ['2', '刷单', '求链接', '广东', true],
  ['2', '小陈', '求链接', '北京', true],
  ['2', '小陈', '', '广东', false],
] as const;
export function prepare() {
  return {
    submitted: false,
    required: '运行前另取一个获准且空闲的 Chrome 或 Edge 浏览器档案',
    params: sample(),
    splitParams: sample(true),
    offlineOnly: {
      filters,
      columns: ['屏蔽模式', '虚构昵称', '合成评论', '地区', '应命中'],
      comments,
      boundaries: {
        targetCount: [0, 1, 20, 4999, 5000, 5001],
        keywordCounts: [0, 1, 2, 299, 300, 301],
      },
    },
  };
}
