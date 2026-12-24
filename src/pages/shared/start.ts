import { createApp, type Component } from 'vue';
import { broken } from './state';
import './style.css';

export function start(root: Component): void {
  const app = createApp(root);
  // A general message only: an error can carry data that must not be shown or logged.
  app.config.errorHandler = () => {
    broken.value = true;
  };
  app.mount('#app');
}
