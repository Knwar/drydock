#!/usr/bin/env node
// The drydock command. Runs the TypeScript CLI through tsx.
import { register } from 'tsx/esm/api';

register();
await import('../host/src/cli.ts');
