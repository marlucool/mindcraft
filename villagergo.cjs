const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillagerGo', version: false,
});

testBot.once('spawn', () => {
  console.log('VillagerGo spawned!');
  setTimeout(() => {
    console.log('Sending: go find villagers and build base');
    testBot.chat('go find villagers and build a base near them');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillagerGo disconnected'));
testBot.on('error', (e) => console.log('VillagerGo error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
