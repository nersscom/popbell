const machines = require('../../machines');

const { server, site } = getApp().globalData;

Page({
  data: { server, site, machines },
});
