const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillageRef', version: false,
});

testBot.once('spawn', () => {
  console.log('VillageRef spawned!');
  setTimeout(() => {
    console.log('Sending: keep searching villagers');
    testBot.chat('keep searching villagers');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillageRef disconnected'));
testBot.on('error', (e) => console.log('VillageRef error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
