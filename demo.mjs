const live = process.argv.includes('--live');
if (live) {
  const bank = process.env.HINDSIGHT_BANK_ID?.trim();
  if (!process.env.HINDSIGHT_API_KEY?.trim() || !bank) {
    console.error('Live demo needs HINDSIGHT_API_KEY and a dedicated HINDSIGHT_BANK_ID.');
    process.exit(1);
  }
} else {
  delete process.env.HINDSIGHT_API_KEY;
}
process.env.LEDGER_DB = ':memory:';
process.env.HOST = '127.0.0.1';
process.env.PORT = process.env.DEMO_PORT || '3001';
console.log('Fresh temporary SQLite workspace. ' + (live ? 'Live Hindsight requested.' : 'Local demo memory only.'));
await import('./server.mjs');
