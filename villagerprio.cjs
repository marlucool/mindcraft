const mineflayer = require('mineflayer');

const testBot = mineflayer.createBot({
  host: '127.0.0.1', port: 25565, username: 'VillagePrio', version: false,
});

testBot.once('spawn', () => {
  console.log('VillagePrio spawned!');
  setTimeout(() => {
    console.log('Sending: search for villagers now, ignore everything else');
    testBot.chat('search for villagers now, ignore everything else');
  }, 3000);
});

testBot.on('message', (m) => {
  console.log(`[SERVER] ${m.toString()}`);
});

testBot.on('end', () => console.log('VillagePrio disconnected'));
testBot.on('error', (e) => console.log('VillagePrio error:', e.message));

setTimeout(() => { testBot.end(); process.exit(0); }, 20000);
