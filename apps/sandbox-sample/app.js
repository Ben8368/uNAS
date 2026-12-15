runAutoOaiApp(async host => {
  const features = await host.features();
  const labels = {
    tabs: '标签页',
    scripting: '脚本注入',
    hostPermissions: '主机权限检查',
    cpu: 'CPU 信息',
    memory: '内存信息',
  };
  const rows = Object.entries(labels).map(([key, label]) => `${label} · ${features[key] ? '支持' : '不可用'}`);
  const records = await host.withSampleRecords(records => records);
  const count = records.reduce((total, record) => total + record.count, 0);
  return {
    title: '安全能力概览',
    rows: ['隔离运行 · 已启用', ...rows, ...records.map(record => `${record.name} · ${record.count} 条`),
      `合成测试数据 · ${count} 条`, '权限边界 · 仅访问已授权能力'],
  };
});
