const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildTaskBriefHash, parseTaskBriefHash, getTaskProjectHash, parseTaskProjectHash } = require('../js/modules/tasks.js');

const childId = 'a8eb3404-b486-4fd4-898a-0670c25b08e5';

test('project URLs preserve names with punctuation and remain distinct from task URLs', () => {
  const name = "Officer's Review / Café #2?";
  const hash = getTaskProjectHash(name);
  assert.equal(parseTaskProjectHash(hash), name);
  assert.equal(parseTaskBriefHash(hash), null);
  assert.equal(parseTaskProjectHash('#tasks/project/POR-12?task=12'), null);
  assert.equal(parseTaskProjectHash('#tasks/%00'), null);
  assert.equal(parseTaskProjectHash('#tasks/%FF'), null);
});

test('shared task routes preserve a saved ID independently of display labels', () => {
  const hash = buildTaskBriefHash('Portal Dévelopment / Web', 'POR-12', '9007199254740993');
  assert.equal(hash, '#tasks/portal-development-web/POR-12?task=9007199254740993');
  assert.deepEqual(parseTaskBriefHash(hash), { id: '9007199254740993', child: false });
  assert.deepEqual(parseTaskBriefHash('#tasks/new-project/NEW-3?task=9007199254740993'),
    { id: '9007199254740993', child: false });
});

test('shared subtask routes are distinct and carry the stored child ID', () => {
  const hash = buildTaskBriefHash('Portal Development', 'POR-12', childId, 'POR-12-S1');
  assert.equal(hash, '#tasks/portal-development/POR-12/POR-12-S1?task=' + childId);
  assert.deepEqual(parseTaskBriefHash(hash), { id: childId, child: true });
});

test('existing checklist brief routes preserve exact parent and item identity', () => {
  const id = 'legacy-9007199254740993-sub_CaseSensitive';
  const hash = buildTaskBriefHash('Recruitment Programme', 'REC-1', id, 'REC-1-1');
  assert.equal(hash, '#tasks/recruitment-programme/REC-1/REC-1-1?task=' + id);
  assert.deepEqual(parseTaskBriefHash(hash), { id, child: true });
  assert.equal(parseTaskBriefHash('#tasks/project/POR-12/S1?task=legacy-9223372036854775808-sub_S1'), null);
  assert.equal(parseTaskBriefHash('#tasks/project/POR-12?task=' + id), null);
});

test('malformed, ambiguous and unsaved shared routes are refused', () => {
  [
    '#tasks', '#tasks/project/POR-12', '#tasks/project/POR-12?task=temp_1',
    '#tasks/project/POR-12?task=3&task=9', '#tasks/project/POR-12?task=9223372036854775808',
    '#tasks/project/POR-12/S1?task=49', '#tasks/project/POR-12?task=' + childId
  ].forEach(hash => assert.equal(parseTaskBriefHash(hash), null));
  assert.equal(buildTaskBriefHash('Portal', 'POR-12', 'temp_1'), '');
});
