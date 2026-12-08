const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillageFocus', version: false,
});

testBot.once('spawn', () => {
  console.log('VillageFocus spawned!');
  setTimeout(() => {
    console.log('Sending: keep searching for villagers, do not get distracted');
    testBot.chat('keep searching for villagers and do not get distracted by other things');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillageFocus disconnected'));
testBot.on('error', (e) => console.log('VillageFocus error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
