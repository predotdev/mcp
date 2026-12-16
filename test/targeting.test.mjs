import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createTools } from '../src/tools.mjs';

function page() {
  const source = readFileSync(new URL('../src/tools.mjs', import.meta.url), 'utf8');
  const lib = source.split('const PAGE_LIB_SOURCE = String.raw' + String.fromCharCode(96))[1].split(String.fromCharCode(96) + ';')[0];
  const nodes = [];
  const window = {getComputedStyle: () => ({opacity: 1})};
  const document = {
    URL: 'https://fixture.test', defaultView: window,
    scrollingElement: {scrollTop: 0, scrollHeight: 900},
    querySelectorAll: q => q === '*' ? nodes : [],
    elementFromPoint: () => nodes[0],
  };
  const add = innerText => nodes.push({
    innerText, tagName: 'BUTTON', ownerDocument: document, isConnected: true,
    getAttribute: () => null, matches: selector => selector !== ":disabled", scrollIntoView() {},
    getBoundingClientRect: () => ({left: 1, top: 1, width: 100, height: 24}),
  });
  vm.runInNewContext(lib, { window, document, crypto: globalThis.crypto, innerHeight: 900, innerWidth: 1000 });
  const api = window.__agent;
  const ref = () => api.snapshot(100).match(/\[(e\d+)\]/)[1];
  add('Details');
  return {api, ref, nodes, add, document};
}

test('stale scans, tab confusion and same-node repurposing cannot redirect a click', () => {
  const p = page(), other = page();
  const ref = p.ref();
  other.ref();
  assert.ok(other.api.point({ref}).error);
  assert.equal(p.api.point({ref}).desc, 'button "Details"');
  p.api.snapshot(50, true, true);
  assert.ok(!p.api.point({ref}).error);
  p.add('Archive');
  p.nodes.reverse();
  const current = p.ref();
  assert.ok(p.api.point({ref}).error);
  p.nodes[0].innerText = 'Delete';
  assert.ok(p.api.point({ref:current}).error);
});
test('reject overlays, disabled controls, duplicate text, and changed URLs', () => {
  const p = page();
  p.add('Details');
  assert.ok(p.api.point({text:'Details'}).error);
  const ref = p.ref();
  p.document.elementFromPoint = () => p.nodes[1];
  assert.ok(p.api.point({ref}).error);
  p.nodes[0].disabled = true;
  assert.match(p.api.point({ref}).error, /disabled/);
  p.nodes[0].disabled = false;
  p.document.URL += '/new';
  assert.match(p.api.point({ref}).error, /changed/);
});
test('an exact unique label is local, a missing or malformed verdict is never an absence', async () => {
  const tab='ABCDEF';
  const info = {targetId:tab,type:'page',url:'https://fixture.test'};
  const chrome = { targets:new Map([[tab,info]]), session:async()=>1, send:async (_, {expression})=>({
    result:{value:expression.includes('window.__agent.snapshot')?'[e11] button "保存"':['Fixture',info.url,'','Processing']},
  })};
  const {TOOLS} = createTools({chrome,contextDirs:new Map(),sleep:async()=>{}});
  const tool = name => TOOLS.find(t => t.name === name);
  const before = globalThis.fetch;
  try {
    globalThis.fetch = () => { throw Error('unexpected request'); };
    assert.match(await tool('chrome_act').run({tab,action:'find',target:'保存'}),/e11/);
    for(const probability of [undefined,null,-1,2,'0']) {
      globalThis.fetch = async()=>Response.json({probability});
      await assert.rejects(tool('chrome_wait').run({tab,condition:'Still busy',gone:true},{apiKey:'fixture'}), /unavailable/i);
    }
  } finally { globalThis.fetch=before; }
});

test('hover guards bind the node, not just its label or coordinates', () => {
  const p = page();
  const ref = p.ref();
  const token = 'fixture';
  assert.equal(p.api.point({ ref }, token).desc, 'button "Details"');
  assert.equal(p.api.ready(token), true);
  p.nodes[0].getBoundingClientRect = () => ({ left: 30, top: 1, width: 100, height: 24 });
  assert.equal(p.api.ready(token), false);
  p.nodes[0].innerText = 'Archive';
  assert.equal(p.api.ready(token), false);
  assert.equal(p.api.ready('other'), false);
});

test('semantic checks discard a positive verdict after the page changes', async () => {
  const tab = 'ABCDEF', info = {targetId:tab, type:'page', url:'https://fixture.test'};
  let ready = true;
  const chrome = {targets:new Map([[tab,info]]), session:async()=>1, send:async (_, {expression}) => ({
    result:{value:expression.includes('window.__agent.snapshot')?'[e11] button "Details"':['Fixture',info.url,'', ready?'Ready':'Processing']},
  })};
  const {TOOLS} = createTools({chrome, contextDirs:new Map(),sleep:async()=>{}});
  const before = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      const probability = ready ? 1 : null;
      ready = false;
      return Response.json({probability});
    };
    await assert.rejects(TOOLS.find(t=>t.name==='chrome_wait').run({tab,condition:'Ready',timeout:1},{apiKey:'fixture'}),/unavailable/);
  } finally { globalThis.fetch = before; }
});
