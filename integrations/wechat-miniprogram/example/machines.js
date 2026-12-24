/** A fictional shop. The same facts as on the demo website, so that the assistant knows them too. */
module.exports = [
  {
    id: 'g1',
    name: 'G1 小炉',
    line: '一次烘 60–120 g，烘完收进柜子',
    price: '¥899',
    facts: [
      ['加热方式', '热风式'],
      ['每锅生豆量', '60–120 g'],
      ['工作噪音', '约 68 dB'],
      ['滤烟', '无，需要开窗'],
      ['整机保修', '1 年'],
    ],
  },
  {
    id: 'g2',
    name: 'G2 滚筒',
    line: '一次烘 100–250 g，能记录和复刻曲线',
    price: '¥2,399',
    facts: [
      ['加热方式', '滚筒式'],
      ['每锅生豆量', '100–250 g'],
      ['工作噪音', '约 58 dB'],
      ['滤烟', '内置活性炭滤芯'],
      ['整机保修', '2 年'],
    ],
  },
];
