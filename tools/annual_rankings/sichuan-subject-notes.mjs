// Detail evidence only. This table does not drive search, matching, or comparisons.
const entries = [
  [
    [
      "益海(广汉)粮油饲料有限公司",
      "益海嘉里(广汉)粮油食品工业有限公司"
    ],
    "原名益海（广汉）粮油饲料有限公司，2026 年 2 月 4 日更为现名。",
    "https://static.cninfo.com.cn/finalpage/2026-08-13/1225470255.PDF#page=68"
  ],
  [
    [
      "中建凯德电子工程设计有限公司",
      "楷德电子工程设计有限公司"
    ],
    "楷德电子工程设计有限公司曾名中建凯德电子工程设计有限公司。",
    "https://scb.nea.gov.cn/uploads/files/20231109/e582526b46118a08b795e1193ed18f40.pdf#page=4"
  ],
  [
    [
      "四川四环锌锗科技有限公司",
      "四川盛屯锌锗科技有限公司"
    ],
    "四川盛屯锌锗科技有限公司曾名四川四环锌锗科技有限公司。",
    "https://static.cninfo.com.cn/finalpage/2024-04-23/1219743732.PDF#page=5"
  ],
  [
    [
      "四川龙蟒矿冶有限责任公司",
      "龙佰四川矿冶有限公司"
    ],
    "龙佰四川矿冶有限公司曾名四川龙蟒矿冶有限责任公司。",
    "https://static.cninfo.com.cn/finalpage/2023-04-28/1216658824.PDF#page=150"
  ],
  [
    [
      "成都极米科技股份有限公司",
      "极米科技股份有限公司"
    ],
    "股份公司设立时名为成都极米科技股份有限公司，后更名为极米科技股份有限公司。",
    "https://big5.sse.com.cn/site/cht/www.sse.com.cn/disclosure/listedinfo/announcement/c/new/2024-08-30/688696_20240830_022N.pdf#page=4"
  ],
  [
    [
      "人瑞人才科技集团有限公司"
    ],
    "人瑞人才科技集团有限公司曾名成都西南人瑞人力资源服务有限公司。",
    "https://www1.hkexnews.hk/listedco/listconews/sehk/2020/0428/2020042800766.pdf#page=18"
  ],
  [
    [
      "帝欧家居集团股份有限公司",
      "帝欧水华集团股份有限公司"
    ],
    "帝欧家居集团股份有限公司于 2025 年 9 月完成工商更名，改称帝欧水华集团股份有限公司。",
    "https://static.cninfo.com.cn/finalpage/2025-09-10/1224647186.PDF#page=1"
  ],
  [
    [
      "四川德胜集团钒钛有限公司",
      "四川省方大钒钛集团有限责任公司"
    ],
    "四川德胜集团钒钛有限公司于 2026 年 6 月更名为四川省方大钒钛集团有限责任公司。",
    "https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2026-06-26/137694_20260626_9LAK.pdf#page=19"
  ],
  [
    [
      "新希望六和股份有限公司",
      "四川新希望农业股份有限公司"
    ],
    "2011 年 12 月 27 日，四川新希望农业股份有限公司经工商核准更名为新希望六和股份有限公司。",
    "https://static.cninfo.com.cn/finalpage/2012-04-26/60911833.PDF#page=40"
  ],
  [
    [
      "四川天齐锂业股份有限公司",
      "天齐锂业股份有限公司"
    ],
    "2016 年 5 月 11 日，四川天齐锂业股份有限公司完成工商更名，改称天齐锂业股份有限公司。",
    "https://static.cninfo.com.cn/finalpage/2016-05-13/1202319066.PDF#page=1"
  ],
  [
    [
      "四川英发睿能科技股份有限公司",
      "安徽英发睿能科技股份有限公司"
    ],
    "据公司披露，2025 年 5 月 16 日总部迁至宜宾并由安徽英发睿能科技股份有限公司更为现名。",
    "https://www1.hkexnews.hk/app/sehk/2026/108318/documents/sehk26031901450_c.pdf#page=100"
  ],
  [
    [
      "盛新锂能集团股份有限公司"
    ],
    "盛新锂能集团股份有限公司曾名广东威华股份有限公司。",
    "https://static.cninfo.com.cn/finalpage/2026-08-25/1225496204.PDF#page=62"
  ],
  [
    [
      "蜀道投资集团有限责任公司"
    ],
    "四川交投集团与四川铁投集团新设合并组建蜀道集团，2021 年 5 月 28 日交割；不接续两家前身的名次。",
    "https://static.sse.com.cn/bond/bridge2/disclosure/announcement/company/c/202507/a4cc0d_20250714_CKJC.pdf#page=16"
  ],
  [
    [
      "四川德康控股集团有限公司"
    ],
    "四川德康控股集团有限公司是四川德康农牧食品集团股份有限公司的控股股东，二者不是同一申报主体。",
    "https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1116/2026111601253.pdf#page=12"
  ],
  [
    [
      "成都冶金实验厂有限公司",
      "成都治金实验厂有限公司"
    ],
    "2024 年版民企榜写作「成都治金实验厂有限公司」；企业官网使用「成都冶金实验厂有限公司」。",
    "https://www.cdyj.net.cn/",
    "private"
  ],
  [
    [
      "四川邦泰投资有限责任公司",
      "四川邦泰投资集团有限责任公司"
    ],
    "民企榜曾以「四川邦泰投资有限责任公司」列名，现保留各版原榜写法。",
    "https://www.scecea.org.cn/uploadfile/2022/1216/20221216020221558.pdf#page=4",
    "private"
  ]
];
const key = name => name.normalize('NFKC').replace(/\s+/gu,'');
const subjects = new Map(entries.flatMap(([names,text,source,only])=>names.map(name=>[key(name),{text,source,only}])));
export function sichuanSubjectNote(name, edition, board){
  if (!Number.isInteger(edition) || edition < (board === 'private' ? 2021 : 2019) || !['enterprise','private'].includes(board)) return null;
  const item=subjects.get(key(name));
  return item && (!item.only || item.only===board) ? item : null;
}
