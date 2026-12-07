import fs from 'fs';
import path from 'path';

function walk(d, a = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'dist') walk(p, a);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) a.push(p);
  }
  return a;
}

const files = walk('src');
const titles = new Set();
const msgs = new Set();
const descs = new Set();
const actions = new Set();

for (const f of files) {
  const t = fs.readFileSync(f, 'utf8');
  let m;
  const rTitle = /<EmptyState[^>]*\btitle=["']([^"']+)["']/g;
  while ((m = rTitle.exec(t))) titles.add(m[1]);
  const rDesc = /<EmptyState[^>]*\bdescription=["']([^"']+)["']/g;
  while ((m = rDesc.exec(t))) descs.add(m[1]);
  const rAct = /<EmptyState[^>]*\bactionLabel=["']([^"']+)["']/g;
  while ((m = rAct.exec(t))) actions.add(m[1]);
  const rMsg = /<LoadingState[^>]*\bmessage=["']([^"']+)["']/g;
  while ((m = rMsg.exec(t))) msgs.add(m[1]);
  // multiline-ish fallbacks for props on next lines
  const rTitle2 = /\btitle=["']([^"']{3,160})["']/g;
  // too noisy — skip
}

console.log('=== EmptyState titles ===');
[...titles].sort().forEach((s) => console.log(s));
console.log('=== EmptyState descriptions ===');
[...descs].sort().forEach((s) => console.log(s));
console.log('=== EmptyState actions ===');
[...actions].sort().forEach((s) => console.log(s));
console.log('=== LoadingState messages ===');
[...msgs].sort().forEach((s) => console.log(s));
console.log('COUNTS', {
  titles: titles.size,
  descs: descs.size,
  actions: actions.size,
  msgs: msgs.size,
});
