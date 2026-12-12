import test from 'node:test';
import assert from 'node:assert/strict';
import {safe, render} from './render.mjs';

test('rejects callbacks, directives, HTML, URLs and oversized diagrams', () => {
  for (const source of ['flowchart TD\nclick A callback', '%%{init: {}}%%\nflowchart TD',
    'flowchart TD\nA[<img src=x>]', 'flowchart TD\nA[https://example.org]', 'a'.repeat(30001)]) {
    assert.equal(safe(source), false);
  }
});
test('DG-15/16: valid component, sequence and state diagrams render; malformed fails', async () => {
  const diagrams = ['flowchart TD\nA --> B', 'sequenceDiagram\nA->>B: Request',
    'stateDiagram-v2\n[*] --> Ready', 'flowchart TD\nA[unclosed'];
  const errors = await render(diagrams.map((source, block) => ({path:'fixture.md', block, source})));
  assert.deepEqual(errors, ['fixture.md block 3: render failed or timed out']);
});
