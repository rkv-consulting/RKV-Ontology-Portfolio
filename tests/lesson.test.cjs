const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),vm=require('node:vm');
test('lesson uses the current repository check and distinguishes missing and substituted IDs',()=>{
  const html=fs.readFileSync(__dirname+'/../lessons/RKV-Lesson-01.html','utf8');
  assert.ok(html.includes(require('../integrations/csv/check.cjs').checkIds.toString()));
  const nodes=Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(m=>[m[1],{setAttribute(){},replaceChildren(){}}]));
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{document:{createElement:()=>({}),getElementById:id=>nodes[id]}});
  assert.match(nodes.result.textContent,/Pass/);
  nodes.drop.onclick();assert.match(nodes.count.textContent,/8 orders/);assert.match(nodes.result.textContent,/missing K5/);
  nodes.swap.onclick();assert.match(nodes.count.textContent,/9 orders/);assert.match(nodes.result.textContent,/missing K5/);
  nodes.no.onclick();assert.match(nodes.answer.textContent,/Correct/);
  nodes.ok.onclick();assert.match(nodes.result.textContent,/Pass/);
});
