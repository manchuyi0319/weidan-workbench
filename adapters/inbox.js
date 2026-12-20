// adapters/inbox.js —— 回收槽文件匹配：按文件名建议订单 / 任务（文档 D4：自动建议，人工确认）

export function stripExt(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

/** 返回 {orderId, taskId, reason} */
export function suggestInbox(entry, orders, tasks) {
  const base = stripExt(entry.name);
  const parts = base.split('__');
  let orderNo = null;
  let taskName = null;
  if (parts.length >= 2) { orderNo = parts[0].trim(); taskName = parts[1].trim(); }

  let order = orderNo ? orders.find(o => o.no === orderNo) : null;
  if (!order) order = orders.find(o => base.includes(o.no)) || null;
  if (!order) return { orderId: null, taskId: null, reason: '未识别' };

  const cands = tasks.filter(t => t.orderId === order.id);
  let task = null;
  if (taskName) task = cands.find(t => base.includes(t.name) || t.name === taskName) || null;
  if (!task) task = cands.find(t => base.includes(t.name)) || null;
  return { orderId: order.id, taskId: task ? task.id : null, reason: task ? '文件名匹配' : '只识别到订单' };
}

/** 下一个版本号 */
export function nextVersionNo(task) {
  const ns = (task.versions || []).map(v => v.n || 0);
  return (ns.length ? Math.max(...ns) : 0) + 1;
}
