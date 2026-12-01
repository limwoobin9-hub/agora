import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, mentioned, plan, route } from '../server/router.ts';
import { DEFAULT_PREFS, makeParticipant, MOCK_MODELS, MODES } from '../src/domain.ts';
import { newRoom } from '../server/store.ts';

const a = { ...makeParticipant('a', 'Atlas'), limit: 3, priority: 2 };
const b = { ...makeParticipant('b', 'Sage + 한'), limit: 3 };
const c = { ...makeParticipant('c', 'Nova'), limit: 1 };
const room = { ...newRoom('Test'), participants: [a, b, c] };
test('all conversation modes have scoped speaking rules', () => {
  const phases: Record<string, string[]> = {
    'Group Chat': ['Respond', 'Respond', 'Respond'], Independent: ['Respond', 'Respond', 'Respond'],
    Discussion: ['Discuss', 'Discuss', 'Discuss'], Debate: ['Make the case', 'Challenge', 'Make the case'],
    Collaboration: ['Plan', 'Contribute', 'Synthesize'], 'Cross Review': ['Draft', 'Review'],
    Spectator: ['Exchange', 'Exchange', 'Exchange', 'Exchange'], Auto: ['Respond'], Manual: [],
  };
  for (const mode of MODES) {
    const result = plan({ ...room, mode }, { text: 'Hello', attachments: [] }, []);
    assert.deepEqual(result.groups.flat().map(turn => turn.phase), phases[mode], mode);
    if (mode === 'Independent') {
      assert.equal(result.groups[0].length, 2);
      assert.ok(result.groups.flat().every(turn => turn.independent));
    }
  }
  const result = plan({ ...room, mode: 'Manual' }, { text: 'Run', targets: [c.id, a.id], attachments: [] }, []);
  assert.deepEqual(result.groups.flat().map(turn => turn.person.id), ['c', 'a']);
  const parallel = plan({ ...room, parallel: true }, { text: 'Run', attachments: [] }, []);
  assert.deepEqual(parallel.groups.map(group => group.length), [2, 1]);
});
test('mentions preserve order and require name boundaries', () => {
  assert.deepEqual(mentioned([a, b, c], '@Sage + 한, @Atlas and @Nova2').map(person => person.id), ['b', 'a']);
});
test('routing validates reasoning, preserves pinned models, and honors promotion setting', () => {
  const complexity = assess('Compare database architecture and verify benchmark risks', 5000);
  assert.equal(complexity.tier, 'advanced');
  assert.match(complexity.reason, /context|depth/);
  assert.equal(route(a, MOCK_MODELS, 'advanced', 'test', DEFAULT_PREFS).model, 'mock-balanced');
  assert.deepEqual(route({ ...a, autoRoute: true }, MOCK_MODELS, 'advanced', 'test', DEFAULT_PREFS),
    { model: 'mock-deep', reasoning: 'high', reason: 'test; advanced model' });
  assert.equal(route({ ...a, autoRoute: true, pinModel: true }, MOCK_MODELS, 'advanced', 'test', DEFAULT_PREFS).model, 'mock-balanced');
  assert.equal(route({ ...a, autoRoute: true }, MOCK_MODELS, 'advanced', 'test', { ...DEFAULT_PREFS, promote: false }).model, 'mock-balanced');
  assert.throws(() => route({ ...a, model: 'mock-swift', reasoning: 'high' }, MOCK_MODELS, 'light', 'test', DEFAULT_PREFS), /reasoning/);
});
