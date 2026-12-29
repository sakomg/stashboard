const loader = document.getElementById('loader');
const problem = loader.querySelector('.loader-error');
const again = loader.querySelector('.button');

function show(message) {
  loader.classList.toggle('stopped', Boolean(message));
  problem.textContent = message ?? '';
  problem.hidden = !message;
  again.hidden = !message;
}

export const showOpening = () => show(null);
export const showNotOpened = (message) => show(message);
export const onTryAgain = (open) => again.addEventListener('click', open);
