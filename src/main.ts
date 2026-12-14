import './style.css';
import { Game } from './engine/Game';

const canvas = document.getElementById('scene') as HTMLCanvasElement | null;
const ui = document.getElementById('ui');

if (!canvas || !ui) {
  throw new Error('index.html is missing #scene or #ui');
}

const game = new Game(canvas, ui);
void game.init();

// Dev builds only: expose the game for console debugging (stripped from production).
if (import.meta.env.DEV) {
  (window as unknown as { game: Game }).game = game;
}
