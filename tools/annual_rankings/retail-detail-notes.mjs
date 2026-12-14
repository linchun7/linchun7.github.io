import {identity} from "./comparison.mjs?v=13";

// Display-only evidence. Do not use this table for identity continuity or comparisons.
const records = [
  {
    "id": "kuanguang-2021",
    "ranks": [
      "chain",
      "supermarket"
    ],
    "names": [
      "河北宽广控股集团有限公司",
      "宽广控股集团有限公司"
    ],
    "text": "2021 年，河北宽广控股集团有限公司更名为宽广控股集团有限公司。",
    "source": "https://www.ikuanguang.com/company-profile.html"
  },
  {
    "id": "changkelong-2021",
    "ranks": [
      "chain",
      "supermarket"
    ],
    "names": [
      "江苏新合作常客隆连锁超市有限公司",
      "江苏新合作常客隆数科商业有限公司"
    ],
    "text": "2021 年 5 月 31 日，江苏新合作常客隆连锁超市有限公司更名为江苏新合作常客隆数科商业有限公司。",
    "source": "https://www.csckl.com/ckl/about1.php"
  },
  {
    "id": "lawson-2023",
    "ranks": [
      "chain"
    ],
    "names": [
      "罗森（中国）投资有限公司",
      "罗森投资有限公司"
    ],
    "text": "2023 年 11 月 24 日，罗森（中国）投资有限公司更名为罗森投资有限公司。",
    "source": "https://www.chinalawson.com.cn/news/220"
  },
  {
    "id": "xinhua-2022",
    "ranks": [
      "supermarket"
    ],
    "names": [
      "新华都购物广场股份有限公司",
      "福建新华都企业管理有限公司"
    ],
    "text": "2022 年，新华都购物广场股份有限公司将 11 家零售子公司的股权转让给其控股股东新华都实业集团股份有限公司。福建新华都企业管理有限公司并非该上市公司更名。",
    "source": "https://static.cninfo.com.cn/finalpage/2022-08-15/1214289701.PDF#page=35"
  },
  {
    "id": "andeli-2019",
    "ranks": [
      "supermarket"
    ],
    "names": [
      "安徽安德利百货股份有限公司",
      "安德利工贸有限公司",
      "安徽安德利工贸有限公司"
    ],
    "text": "2019 年 12 月 26 日，安徽安德利百货股份有限公司设立全资子公司安徽安德利工贸有限公司。两者为不同法人。",
    "source": "https://static.cninfo.com.cn/finalpage/2019-12-28/1207200069.PDF#page=1"
  },
  {
    "id": "shoushang-1819",
    "ranks": [
      "chain"
    ],
    "years": [
      2018,
      2019
    ],
    "names": [
      "北京首商集团股份有限公司"
    ],
    "text": "2018 年榜列门店数不含专业店，2019 年含专业店，两年门店数不宜直接比较。",
    "source": "https://static.cninfo.com.cn/finalpage/2021-03-05/1209338095.PDF#page=33"
  },
  {
    "id": "tianhong-1619",
    "ranks": [
      "chain"
    ],
    "years": [
      2016,
      2017,
      2018,
      2019
    ],
    "names": [
      "天虹商场股份有限公司"
    ],
    "text": "2016、2018 年榜列门店数含便利店，2017、2019 年不含，不宜直接比较。",
    "source": "https://vip.stock.finance.sina.com.cn/corp/view/vCB_AllBulletinDetail.php?id=5085035&stockid=002419"
  },
  {
    "id": "youhao-2223",
    "ranks": [
      "supermarket"
    ],
    "years": [
      2022,
      2023
    ],
    "names": [
      "新疆友好（集团）股份有限公司"
    ],
    "text": "2022 年榜列门店数对应大型超市及标准超市，2023 年还包含便利店，两年门店数不宜直接比较。",
    "source": "https://money.finance.sina.com.cn/corp/view/vCB_AllBulletinDetail.php?id=10165872&stockid=600778"
  },
  {
    "id": "xingsheng-2122",
    "ranks": [
      "chain"
    ],
    "years": [
      2021,
      2022
    ],
    "names": [
      "兴盛社区网络服务股份有限公司"
    ],
    "text": "两年连锁榜门店数不宜直接比较。按单独统计的芙蓉兴盛品牌便利店口径，2021 年为 5,280 家，2022 年为 5,398 家。",
    "source": "https://assets.kpmg.com/content/dam/kpmgsites/cn/pdf/zh/2023/05/china-convenience-store-development-report-2023.pdf.coredownload.inline.pdf#page=16"
  },
  {
    "id": "suning-1718",
    "ranks": [
      "chain"
    ],
    "years": [
      2017,
      2018
    ],
    "names": [
      "苏宁易购集团股份有限公司"
    ],
    "text": "2018 年门店总数包含自营门店、零售云加盟店和迪亚加盟店，增加的门店并非全部来自自营开店。",
    "source": "https://static.cninfo.com.cn/finalpage/2019-03-30/1205967513.PDF#page=3"
  },
  {
    "id": "kidswant-2023",
    "ranks": [
      "chain"
    ],
    "years": [
      2022,
      2023
    ],
    "names": [
      "孩子王儿童用品股份有限公司"
    ],
    "text": "2023 年，孩子王收购乐友 65% 股权并纳入合并报表。公司年报与原榜门店统计口径不同，不能把榜列门店差额全部归为此次收购。",
    "source": "https://static.cninfo.com.cn/finalpage/2024-04-25/1219798730.PDF#page=48"
  },
  {
    "id": "kidswant-siyu-2025",
    "ranks": [
      "chain"
    ],
    "years": [
      2025
    ],
    "names": [
      "孩子王儿童用品股份有限公司"
    ],
    "text": "2025 年，孩子王收购丝域。2026 年版门店数包括 1,204 家亲子家庭服务门店和 2,617 家科技养发门店，并非全部为母婴门店。",
    "source": "https://disc.static.szse.cn/disc/disk03/finalpage/2026-04-09/6211f884-a7e2-4554-8921-21096b746653.PDF#page=13"
  }
];

export function retailDetailNotes(row, edition, kind) {
  const key = identity(row.name);
  return records.filter(({ranks, years, names}) =>
    ranks.includes(kind) && (!years || years.includes(edition.dataYear)) &&
    names.some(name => identity(name) === key)
  );
}
