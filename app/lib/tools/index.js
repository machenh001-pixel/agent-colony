'use strict';
// Wisdom Tool Engine 工具总装:一次 require 即装载全部 8 大体系 38 个工具(文档6 §9 插件架构)。
// 新增工具:在 tools/ 下新模块内 W.register({...}) 后在此加一行 require。
require('./chinese.js');    // A 中国(7)
require('./indian.js');     // B 印度(5)
require('./western.js');    // C 西方占星(6)
require('./divination.js'); // D 塔罗/雷诺曼/如尼/数字命理(4)
require('./calendars.js');  // 历法:玛雅/埃及/伊斯兰/波斯/阿布贾德(6)
require('./knowledge.js');  // E/F/G/H 知识研读 + Ifá 阻塞接口 + 阿拉伯点(10)
module.exports = require('../wtool.js');
