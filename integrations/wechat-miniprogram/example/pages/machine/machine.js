const machines = require('../../machines');

const { server, site } = getApp().globalData;

Page({
  data: { server, site, machine: machines[0], vars: {} },
  onLoad({ id }) {
    const machine = machines.find((one) => one.id === id) || machines[0];
    this.setData({ machine, vars: { 型号: machine.name } });
  },
  askAboutNoise() {
    this.selectComponent('#assistant').ask(`${this.data.machine.name}晚上用会不会太吵？`);
  },
});
