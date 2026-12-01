import type { Message, Model, Participant, Preferences, Room, SendInput } from '../src/domain.ts';

type Tier = Model['tier'];
export function assess(text: string, historyLength: number, files = 0) {
  const factors: string[] = [];
  let score = 0;
  function add(condition: boolean, points: number, factor: string) {
    if (condition) { score += points; factors.push(factor); }
  }
  add(text.length >= 160, 1, 'long request');
  add(text.length >= 650 || historyLength >= 5000, 2, 'extended context');
  add(/compare|trade.?off|proof|reason|architecture|benchmark|비교|증명|구조|추론/i.test(text), 2, 'reasoning depth');
  add(/algorithm|database|research|statistics|알고리즘|의학|통계|연구/i.test(text), 1, 'specialized topic');
  add(/search the web|run code|look up|검색해|실행해/i.test(text), 1, 'requested external work');
  add(/review|verify|audit|critical|risk|검증|검토|위험/i.test(text), 2, 'review or error risk');
  add(files > 0, 1, 'attachment context');
  return { tier: (score >= 4 ? 'advanced' : score >= 2 ? 'standard' : 'light') as Tier, reason: factors.join(', ') || 'short direct request' };
}

export function route(person: Participant, models: Model[], preferred: Tier, why: string, prefs: Preferences) {
  const fixed = models.find(model => model.id === person.model);
  const tiers: Tier[] = ['light', 'standard', 'advanced'];
  const tier = !prefs.promote && fixed && tiers.indexOf(fixed.tier) < tiers.indexOf(preferred) ? fixed.tier : preferred;
  const eligible = models.filter(model => !person.pinReasoning || !person.reasoning || model.reasoning.includes(person.reasoning));
  const model = !person.autoRoute || person.pinModel
    ? fixed ?? (!person.model && !person.pinModel ? eligible[0] : undefined)
    : eligible.find(item => item.tier === tier) ?? (fixed && eligible.includes(fixed) ? fixed : eligible[0]);
  if (!model) throw new Error('No supported model matches this participant’s configuration.');
  if (person.reasoning && (person.pinReasoning || !person.autoRoute) && !model.reasoning.includes(person.reasoning)) {
    throw new Error('The selected model does not support the configured reasoning level.');
  }
  const desired = preferred === 'light' ? 'low' : preferred === 'advanced' ? 'high' : 'medium';
  const reasoning = person.autoRoute && !person.pinReasoning
    ? [desired, person.reasoning, 'medium', ...model.reasoning].find(level => model.reasoning.includes(level)) ?? ''
    : person.reasoning;
  return { model: model.id, reasoning, reason: person.autoRoute ? `${why}; ${model.tier} model` : 'Participant settings' };
}

export function mentioned(people: Participant[], text: string) {
  return people.map(person => {
    const escaped = person.name.replace(/[^\p{L}\p{N}\s]/gu, '\\$&');
    const match = new RegExp('(?:^|[^\\p{L}\\p{N}_])@' + escaped + '(?![\\p{L}\\p{N}_])', 'iu').exec(text);
    return { person, index: match?.index ?? -1 };
  }).filter(item => item.index >= 0).sort((a, b) => a.index - b.index).map(item => item.person);
}
export interface Turn { person: Participant; phase: string; independent?: boolean }
export interface Plan { groups: Turn[][]; mode: Room['mode'] }
export function plan(room: Room, input: SendInput, history: Message[], tier?: Tier): Plan {
  const mentions = mentioned(room.participants, input.text);
  const targeted = input.targets?.length ? input.targets.flatMap(id => room.participants.filter(person => person.id === id)) : mentions;
  const target = history.find(item => item.id === input.replyTo);
  const replying = !targeted.length && target?.provider ? room.participants.find(item => item.id === target.authorId) : undefined;
  const auto = room.participants.filter(item => item.autoSpeak).sort((a, b) => b.priority - a.priority);
  const people = Array.from(new Set(targeted.length ? targeted : replying ? [replying] : room.mode === 'Manual' ? [] : auto)).filter(item => item.limit > 0);
  const level = tier ?? assess(input.text, history.reduce((sum, item) => sum + item.text.length, 0), input.attachments.length).tier;
  const mode = room.mode === 'Auto' ? (level === 'advanced' ? 'Cross Review' : level === 'standard' ? 'Discussion' : 'Group Chat') : room.mode;
  const selected = room.mode === 'Auto' && !targeted.length && !replying
    ? people.slice(0, level === 'light' ? 1 : 2) : people;
  let phases: Turn[] = [];
  if (mode === 'Cross Review') {
    phases = selected.slice(0, 2).map((person, index) => ({ person, phase: index ? 'Review' : 'Draft' }));
  } else if (mode === 'Collaboration') {
    phases = selected.map((person, index) => ({ person, phase: index === 0 ? 'Plan' : index === selected.length - 1 ? 'Synthesize' : 'Contribute' }));
  } else {
    const rounds = mode === 'Spectator' || room.limits.continuous && ['Discussion', 'Debate'].includes(mode) ? room.limits.rounds : 1;
    for (let round = 0; round < rounds; round++) {
      for (const [index, person] of selected.entries()) {
        if (round >= person.limit) continue;
        const phase = mode === 'Debate' ? (index + round) % 2 ? 'Challenge' : 'Make the case'
          : mode === 'Spectator' ? 'Exchange' : round ? 'Follow up' : mode === 'Discussion' ? 'Discuss' : 'Respond';
        phases.push({ person, phase, independent: mode === 'Independent' });
      }
    }
  }
  const limited = phases.slice(0, room.limits.calls);
  const parallel = mode === 'Independent' || (mode === 'Group Chat' || mode === 'Manual') && room.parallel;
  const size = parallel ? room.limits.parallel : 1;
  return { mode, groups: Array.from({ length: Math.ceil(limited.length / size) }, (_, index) => limited.slice(index * size, index * size + size)) };
}
