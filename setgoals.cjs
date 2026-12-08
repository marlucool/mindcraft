const mineflayer = require('mineflayer');

const commands = [
  'find village',
  'get iron',
  'build simple base'
];

let idx = 0;
const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'GoalSetter', version: false,
});

testBot.once('spawn', () => {
  console.log('GoalSetter spawned!');
  sendNext();
});

function sendNext() {
  if (idx >= commands.length) {
    setTimeout(() => { testBot.end(); process.exit(0); }, 8000);
    return;
  }
  const cmd = commands[idx];
  console.log(`\n[GOAL] Sending: "${cmd}"`);
  testBot.chat(cmd);
  idx++;
  setTimeout(sendNext, 15000);
}

testBot.on('message', (m) => {
  const t = m.toString();
  if (t.includes('CornBotVL')) {
    console.log(`[SERVER] ${t}`);
  }
});

testBot.on('end', () => console.log('GoalSetter disconnected'));
testBot.on('error', (e) => console.log('GoalSetter error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 120000);
