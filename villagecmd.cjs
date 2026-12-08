const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillageCmd', version: false,
});

testBot.once('spawn', () => {
  console.log('VillageCmd spawned!');
  setTimeout(() => {
    console.log('Sending: find village');
    testBot.chat('find village');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillageCmd disconnected'));
testBot.on('error', (e) => console.log('VillageCmd error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
