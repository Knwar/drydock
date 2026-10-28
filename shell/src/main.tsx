import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connect } from './lib/api';
import './styles.css';

const root = createRoot(document.getElementById('root')!);
connect().then(
  () => root.render(<App />),
  (e) => root.render(<div className="page"><h1>Drydock</h1><div className="error">Could not reach the daemon: {String(e.message ?? e)}</div></div>),
);
