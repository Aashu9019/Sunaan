import { createRoot } from 'react-dom/client';
import { getToken } from '../lib/auth';
import { loadGroup, loadLibrary } from '../lib/library';
import { joinRoom } from '../lib/room';
import App from './App';
import { start } from './shell';
import './styles.css';

await start();
void loadLibrary();
if (getToken()) {
  void loadGroup();
  const [room, name] = [localStorage.getItem('groove:room'), localStorage.getItem('groove:name')];
  if (room && name) joinRoom(room, name);
}
createRoot(document.getElementById('root')!).render(<App />);
