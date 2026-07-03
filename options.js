async function loadSettings() {
  const { apiKey, model, columns } = await browser.storage.local.get(['apiKey', 'model', 'columns']);
  if (apiKey) document.getElementById('apiKey').value = apiKey;
  if (model) document.getElementById('model').value = model;
  if (columns) document.getElementById('columns').value = columns;
}

function showToast(message, type) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast toast-${type}`;
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const apiKey = document.getElementById('apiKey').value.trim();
  const model = document.getElementById('model').value;

  if (!apiKey) {
    showToast('Please enter your API key', 'error');
    return;
  }

  if (!apiKey.startsWith('gsk_')) {
    showToast('API key should start with gsk_', 'error');
    return;
  }

  const columns = document.getElementById('columns').value.trim();
  await browser.storage.local.set({ apiKey, model, columns });
  showToast('Settings saved!', 'success');
});

loadSettings();
