const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'MoveCmd', version: false,
});

testBot.once('spawn', () => {
  console.log('MoveCmd spawned!');
  setTimeout(() => {
    console.log('Sending: move away 50');
    testBot.chat('move away 50');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('MoveCmd disconnected'));
testBot.on('error', (e) => console.log('MoveCmd error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
