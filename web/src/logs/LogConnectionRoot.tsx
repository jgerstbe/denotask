import { useEffect } from 'react';
import { startLogConnection } from './logConnection';

/** Mounted once in the app root: keeps the singleton `/logs` connection alive. */
export function LogConnectionRoot() {
  useEffect(() => startLogConnection(), []);
  return null;
}
