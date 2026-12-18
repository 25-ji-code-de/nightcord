/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readBrowserScript } from '../scripts/browser-source.mjs';

function fixture() {
  const context = vm.createContext({ console, TextEncoder, TextDecoder, atob, btoa, crypto, setTimeout: (...args) => setTimeout(...args).unref() });
  for (const file of ['event-bus.js', 'js/services/message-policy.js', 'js/services/message-commands.js', 'js/services/ai-conversation.js', 'js/renderer/resources.js', 'js/renderer/parser.js']) {
    vm.runInContext(readBrowserScript(file), context);
  }
  const bus = vm.runInContext('new EventBus()', context);
  const Commands = vm.runInContext('MessageCommands', context);
  const sent = [], asks = [], errors = [], notices = [];
  let accepts = true;
  const aiConfig = {
    getAllDisplayNames: () => ['Nako'],
    detectAITrigger: text => /^\/nako(?:\s|$)/i.test(text)
      ? { persona: 'nako', displayName: 'Nako', prompt: text.slice(5).trim() } : null
  };
  bus.on('nako:ask', data => asks.push(data));
  bus.on('error', data => errors.push(data.message));
  bus.on('message:notice', data => notices.push(data.message));
  const commands = new Commands({
    eventBus: bus, aiConfig, typeSource: '[A-Za-z][A-Za-z0-9-]*',
    send: message => { if (!accepts) return false; sent.push(message); return true; },
    spacing: text => text.replaceAll('中文English', '中文 English')
  });
  return { context, bus, commands, sent, asks, errors, notices, aiConfig, reject: () => { accepts = false; } };
}

test('commands validate both raw and formatted length without losing rejected drafts', () => {
  const h = fixture();
  assert.equal(h.commands.submit('x'.repeat(257)), false);
  assert.equal(h.commands.submit('x'.repeat(247) + '中文English'), false);
  assert.equal(h.sent.length, 0);
  assert.equal(h.errors.length, 2);
  assert.equal(h.commands.submit('中文English [stamp_0001]'), true);
  assert.equal(h.sent[0], '中文 English [stamp:0001]');
});

test('formatting protects valid SEKAI tokens, multiline blocks and nested markdown', () => {
  const { commands } = fixture();
  for (const input of [
    '<$SEKAI:Format::中文English>',
    '<$SEKAI:Code:lang=js>\r\n中文English\r\n<&SEKAI>',
    '**中文English**', '`中文English`', '||中文English||', '__SEKAI_0__ <$SEKAI:Format::中文English>'
  ]) assert.equal(commands.format(input), input);
  assert.equal(commands.format('<$SEKAI:123::中文English>'), '<$SEKAI:123::中文 English>');
});

test('AI commands run once after successful broadcast and never on incoming messages', () => {
  const h = fixture();
  assert.equal(h.commands.submit('/nako'), false);
  assert.equal(h.asks.length, 0);
  assert.equal(h.commands.submit('/nako 你好'), true);
  assert.equal(h.sent[0], '/nako 你好');
  assert.equal(h.asks[0].prompt, '你好');
  h.bus.emit('message:received', { name: 'Peer', message: '/nako 你好' });
  assert.equal(h.asks.length, 1);
  h.reject();
  assert.equal(h.commands.submit('/nako 再见'), false);
  assert.equal(h.asks.length, 1);
});

test('AI starts on the matching echo, cancellation drops the late answer and stale history', () => {
  const h = fixture(), calls = [], cancelled = [], sent = [];
  const Conversation = vm.runInContext('AIConversation', h.context);
  const conversation = new Conversation({ eventBus: h.bus, aiConfig: h.aiConfig, getUsername: () => 'Me',
    getRoom: () => 'one', getUser: () => ({ id: 'me' }), settings: { getItem: () => 0 },
    ask: (prompt, options) => calls.push(options.questionId), cancel: id => cancelled.push(id), send: text => sent.push(text) });
  h.commands.confirmQuestion = true;
  assert.equal(h.commands.submit('/nako 你好'), true);
  assert.deepEqual(calls, []);
  const echo = { name: 'Me', user: { id: 'me' }, timestamp: 123, questionId: 123, clientMessageId: h.asks[0].clientMessageId, message: '/nako 你好' };
  h.bus.emit('message:received', echo); h.bus.emit('message:received', echo);
  assert.deepEqual(calls, [123]);
  h.bus.emit('nako:stream:start', { questionId: 123, messageId: 'stream' });
  h.bus.emit('messages:revised', { roomname: 'one', messages: [{ timestamp: 123, version: 1, recalled: true, text: '' }] });
  h.bus.emit('room:history-page', { roomname: 'one', messages: [echo] });
  h.bus.emit('nako:stream:end', { questionId: 123, messageId: 'stream', fullContent: 'late' });
  assert.deepEqual(cancelled, ['stream']); assert.deepEqual(sent, []);
  assert.equal(conversation.getRecentHistory().length, 0);
});

test('clear resets context locally and requests input clearing without broadcasting', () => {
  const h = fixture();
  let clears = 0, sent = 0;
  h.bus.on('nako:clear', () => clears++);
  h.bus.on('message:sent', () => sent++);
  assert.equal(h.commands.submit('/CLEAR'), true);
  assert.equal(clears, 1);
  assert.equal(sent, 1);
  assert.equal(h.sent.length, 0);
  assert.equal(h.notices.length, 1);
});

test('AI context survives preview confirmation, filters clears and changes rooms without UI state', () => {
  const h = fixture();
  const Conversation = vm.runInContext('AIConversation', h.context);
  const settings = new Map();
  let room = 'one';
  const user = { id: 'sekai:one' };
  const calls = [], forwarded = [];
  const conversation = new Conversation({
    eventBus: h.bus, aiConfig: h.aiConfig,
    loadMessages: () => [{ user: 'Peer', text: 'old', timestamp: 1 }],
    getUser: () => user, getRoom: () => room, getUsername: () => 'Me',
    settings: { getItem: key => settings.get(key), setItem: (key, value) => settings.set(key, value) },
    ask: (prompt, options) => calls.push({ prompt, options }), send: message => forwarded.push(message)
  });
  h.bus.emit('room:joining', { roomname: room });
  h.bus.emit('nako:stream:end', { messageId: 'preview', user: 'Nako', fullContent: ' hello ' });
  assert.equal(conversation.getRecentHistory().length, 2);
  assert.equal(forwarded[0], '[Nako]hello');
  const echo = { name: 'Nako', message: 'hello', timestamp: 100, sender: user, isNako: true };
  h.bus.emit('message:received', echo);
  h.bus.emit('message:received', echo);
  assert.equal(conversation.getRecentHistory().length, 2);
  assert.equal(conversation.pending.size, 0);
  h.bus.emit('nako:ask', { prompt: 'next' });
  assert.equal(calls[0].options.history[1].isBot, true);
  h.bus.emit('nako:clear');
  assert.equal(conversation.getRecentHistory().length, 0);
  assert.ok(settings.has('nightcord-nako-clear-timestamp'));
  conversation.clearTimestamp = 0;
  room = 'two'; h.bus.emit('room:joining', { roomname: room });
  assert.equal(conversation.getRecentHistory().length, 1);
});

test('SEKAI parser runs without a renderer and retains tolerant decoding and token limits', () => {
  const { context } = fixture();
  const Parser = vm.runInContext('SekaiParser', context);
  const parser = new Parser({ maxTokensPerMessage: 1 });
  const tokens = parser.tokenize('<$SEKAI:Mention:type=user;display=A+B%ZZ:id> <$SEKAI:Stamp::stamp0001>');
  assert.equal(tokens.filter(token => token.type === 'sekai').length, 1);
  assert.equal(tokens[0].desc.display, 'A B%ZZ');
  assert.equal(new Parser().tokenize('<$SEKAI:Format:enc=base64:aGk=>')[0].payload, 'hi');
});

test('paged history keeps AI context chronological without displacing recent messages or replaying commands', () => {
  const h = fixture(), Conversation = vm.runInContext('AIConversation', h.context);
  const conversation = new Conversation({ eventBus: h.bus, aiConfig: h.aiConfig,
    loadMessages: () => [], getUser: () => ({ id: 'me' }), getRoom: () => 'one', getUsername: () => 'Me',
    settings: { getItem() {}, setItem() {} }, ask() { assert.fail('History must not execute AI commands'); }, send() {} });
  const row = timestamp => ({ name: 'Peer', message: '/nako ' + timestamp, timestamp });
  h.bus.emit('room:history-page', { roomname: 'one', messages: [row(20), row(30)] });
  h.bus.emit('room:history-page', { roomname: 'one', messages: [row(10), row(20)] });
  h.bus.emit('room:history-page', { roomname: 'other', messages: [row(40)] });
  assert.deepEqual(Array.from(conversation.getRecentHistory(), item => item.message), ['/nako 10', '/nako 20', '/nako 30']);
  h.bus.emit('room:history-page', { roomname: 'one', messages: Array.from({ length: 2000 }, (_, i) => row(i + 100)) });
  h.bus.emit('room:history-page', { roomname: 'one', messages: [row(10)] });
  assert.equal(conversation.messages.length, 2000);
  assert.equal(conversation.getRecentHistory(1)[0].message, '/nako 2099');
  assert.equal(h.asks.length, 0);
});

test('loading an old AI reply does not confirm a new identical preview', () => {
  const h = fixture(), Conversation = vm.runInContext('AIConversation', h.context), user = { id: 'sekai:me' };
  const conversation = new Conversation({ eventBus: h.bus, aiConfig: h.aiConfig,
    loadMessages: () => [], getUser: () => user, getRoom: () => 'one', getUsername: () => 'Me',
    settings: { getItem() {}, setItem() {} }, ask() {}, send() {} });
  h.bus.emit('nako:stream:end', { messageId: 'new', user: 'Nako', fullContent: 'hello' });
  const old = { name: 'Nako', message: 'hello', timestamp: 1, sender: user, isNako: true };
  h.bus.emit('room:history-page', { roomname: 'one', before: true, messages: [old] });
  assert.equal(conversation.pending.size, 1);
  assert.equal(conversation.messages.length, 2);
  h.bus.emit('room:history-page', { roomname: 'one', before: false, messages: [{ ...old, timestamp: Date.now() + 100 }] });
  assert.equal(conversation.pending.size, 0);
  assert.equal(conversation.messages.length, 2);
});

test('send-side SEKAI v2 repair fixes IME typos, casing, missing colons and closers safely', () => {
  const h = fixture();
  const Parser = vm.runInContext('SekaiParser', h.context);
  const parser = new Parser();

  const cases = [
    ['＜$SEKAI：Format：color＝ff0000：注意：中文；保留＞', '<$SEKAI:Format:color=ff0000:注意：中文；保留>'],
    ['<￥sekai: Stamp : stamp0042 >', '<$SEKAI:Stamp:: stamp0042 >'],
    ['<$sekai:Stamp:stamp0042>', '<$SEKAI:Stamp::stamp0042>'],
    ['<$SEKAI:Reply:1712345678901>', '<$SEKAI:Reply::1712345678901>'],
    ['<$SEKAI:Embed:https://example.com/song>', '<$SEKAI:Embed::https://example.com/song>'],
    ['<$SEKAI:Image:https://example.com/a.png>', '<$SEKAI:Image::https://example.com/a.png>'],
    ['<$SEKAI:Reply::1712345678901 你好', '<$SEKAI:Reply::1712345678901> 你好'],
    ['<$SEKAI:Format:color=ff0000:红色的字', '<$SEKAI:Format:color=ff0000:红色的字>'],
    ['<$SEKAI:Code:lang=js>\nconst x = 1;\n<&sekai>', '<$SEKAI:Code:lang=js>\nconst x = 1;\n<&SEKAI>'],
    ['<$SEKAI:Code:lang=js>\nconst x = 1;', '<$SEKAI:Code:lang=js>\nconst x = 1;\n<&SEKAI>'],
  ];

  for (const [input, expected] of cases) {
    const repaired = h.commands.constructor.repairSekaiV2(input);
    assert.equal(repaired, expected, `repair(${input})`);
    const tokens = parser.tokenizeV2(repaired);
    assert.ok(tokens.some(t => t.type === 'sekai'), `repaired token should parse: ${repaired}`);
  }

  // Code spans, invalid types, and truncated UUIDs must stay untouched.
  for (const untouched of [
    '`<$sekai:Stamp:stamp0042>`',
    '```\n<$sekai:Reply:123>\n```',
    '<$SEKAI:123::payload>',
    '<$SEKAI:Image:w=100;h=100:550e8400-e29b-41d4',
    '<$SEKAI:Format:enc=base64:abc'
  ]) {
    assert.equal(h.commands.constructor.repairSekaiV2(untouched), untouched);
  }

  assert.equal(h.commands.submit('＜$sekai：Format：color＝ff0000：中文English＞'), true);
  assert.equal(h.sent.at(-1), '<$SEKAI:Format:color=ff0000:中文English>');
});

test('empty [] pairs are stripped before send without affecting code, SEKAI tokens or URLs', () => {
  const h = fixture();
  assert.equal(h.commands.submit('[]'), false);
  assert.equal(h.commands.submit('[] [[]]'), false);
  assert.equal(h.sent.length, 0);
  assert.equal(h.errors.length, 0);

  assert.equal(h.commands.submit('你好 []'), true);
  assert.equal(h.sent.at(-1), '你好');

  assert.equal(h.commands.submit('前 [] 后'), true);
  assert.equal(h.sent.at(-1), '前 后');

  assert.equal(h.commands.submit('前[]后'), true);
  assert.equal(h.sent.at(-1), '前后');

  assert.equal(h.commands.submit('`const a = []` []'), true);
  assert.equal(h.sent.at(-1), '`const a = []`');

  assert.equal(h.commands.submit('<$SEKAI:Code::const a = []> []'), true);
  assert.equal(h.sent.at(-1), '<$SEKAI:Code::const a = []>');

  assert.equal(h.commands.submit('https://example.com/?a[]=1 []'), true);
  assert.equal(h.sent.at(-1), 'https://example.com/?a[]=1');
});

test('unclosed or multiline || spoilers are blocked while valid spoilers and code pass', () => {
  const h = fixture();
  assert.equal(h.commands.submit('||剧透内容'), false);
  assert.match(h.errors.at(-1), /未闭合/);

  assert.equal(h.commands.submit('||第一行\n第二行||'), false);
  assert.match(h.errors.at(-1), /不能跨行/);

  assert.equal(h.commands.submit('||已闭合|| 和 ||没闭合'), false);
  assert.match(h.errors.at(-1), /未闭合/);
  assert.equal(h.sent.length, 0);

  assert.equal(h.commands.submit('||正常剧透||'), true);
  assert.equal(h.commands.submit('`a || b` 和 ||剧透||'), true);
  assert.equal(h.commands.submit('<$SEKAI:Code::a || b>'), true);
  assert.equal(h.sent.length, 3);
});
