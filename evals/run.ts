import 'dotenv/config';
import { runEvals } from './src/run.js';

runEvals().catch((err) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});
