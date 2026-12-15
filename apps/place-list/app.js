runApp(async ({ syscall }) => {
  const { text } = await syscall('input.text');
  const places = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const unique = [...new Set(places)];
  const invalid = unique.filter(place => Array.from(place).length > 300);
  return {
    title: '地点清单预检结果',
    rows: [
      '非空地点 ' + places.length + ' 个',
      '重复 ' + (places.length - unique.length) + ' 个',
      '超过 300 字 ' + invalid.length + ' 个',
      '可用地点 ' + (unique.length - invalid.length) + ' 个',
      ...invalid.slice(0, 8).map(place => '过长 · ' + Array.from(place).slice(0, 30).join('') + '…'),
    ],
  };
});
