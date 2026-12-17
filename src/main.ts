import './style.css';
import { Game } from './engine/Game';
import { LoginScreen } from './ui/Login';

const canvas = document.getElementById('scene') as HTMLCanvasElement | null;
const ui = document.getElementById('ui');

if (!canvas || !ui) {
  throw new Error('index.html is missing #scene or #ui');
}

// sign in first: a developer's saved game is loaded into this device before the game reads it
void LoginScreen.run(ui).then((account) => {
  const game = new Game(canvas, ui, account);
  void game.init();
  // Dev builds only: expose the game for console debugging (stripped from production).
  if (import.meta.env.DEV) {
    (window as unknown as { game: Game }).game = game;
  }
});
