const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillageGo', version: false,
});

testBot.once('spawn', () => {
  console.log('VillageGo spawned!');
  setTimeout(() => {
    console.log('Sending: find a village and build a base there');
    testBot.chat('find a village and build a base there');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillageGo disconnected'));
testBot.on('error', (e) => console.log('VillageGo error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
