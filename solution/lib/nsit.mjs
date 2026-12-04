import { main } from './cli.mjs';

const [, , dir, ...argv] = process.argv;
process.exitCode = main(argv, dir);
