function populateSuggestions(ids) {
  const datalist = document.getElementById('modelSuggestions');
  datalist.textContent = '';
  (ids || []).forEach(id => {
    const option = document.createElement('option');
    option.value = id;
    datalist.appendChild(option);
  });
}

async function loadSettings() {
  const { apiKey, model, columns, profile, modelSuggestions } =
    await browser.storage.local.get(['apiKey', 'model', 'columns', 'profile', 'modelSuggestions']);
  if (apiKey) document.getElementById('apiKey').value = apiKey;

  populateSuggestions(modelSuggestions);

  // A model saved before Groq retired it would fail at the API with an opaque
  // error. Upgrade it to the recommended replacement and persist that, so
  // extraction keeps working whether or not the user saves again.
  const resolved = resolveModel(model);
  document.getElementById('model').value = resolved;
  if (model && model !== resolved) {
    await browser.storage.local.set({ model: resolved });
    showToast(`${model} is no longer available — switched to ${resolved}`, 'success');
  }
  if (columns) document.getElementById('columns').value = columns;
  if (profile?.education)       document.getElementById('profileEducation').value = profile.education;
  if (profile?.years != null)  document.getElementById('profileYears').value = profile.years;
  if (profile?.clearances)     document.getElementById('profileClearances').value = profile.clearances;
  if (profile?.certifications) document.getElementById('profileCertifications').value = profile.certifications;
  if (profile?.abilities)     document.getElementById('profileAbilities').value = profile.abilities;
  if (profile?.technologies)  document.getElementById('profileTechnologies').value = profile.technologies;
  if (profile?.skills)        document.getElementById('profileSkills').value = profile.skills;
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
  const model = resolveModel(document.getElementById('model').value);

  if (!apiKey) {
    showToast('Please enter your API key', 'error');
    return;
  }

  if (!apiKey.startsWith('gsk_')) {
    showToast('API key should start with gsk_', 'error');
    return;
  }

  const columns = document.getElementById('columns').value.trim();
  const yearsRaw = document.getElementById('profileYears').value;
  const profile = {
    education:       document.getElementById('profileEducation').value || null,
    years:           yearsRaw !== '' ? Number(yearsRaw) : null,
    clearances:      document.getElementById('profileClearances').value.trim() || null,
    certifications:  document.getElementById('profileCertifications').value.trim() || null,
    abilities:    document.getElementById('profileAbilities').value.trim(),
    technologies: document.getElementById('profileTechnologies').value.trim(),
    skills:       document.getElementById('profileSkills').value.trim(),
  };
  await browser.storage.local.set({ apiKey, model, columns, profile });
  showToast('Settings saved!', 'success');
});

document.getElementById('refreshModelsBtn').addEventListener('click', async () => {
  const btn = document.getElementById('refreshModelsBtn');
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) {
    showToast('Enter your API key first', 'error');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Loading...';
  try {
    const response = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { 'Authorization': `Bearer ${apiKey}` },
    });
    if (!response.ok) {
      let message = `Groq returned ${response.status}`;
      try {
        const err = await response.json();
        message = err.error?.message || message;
      } catch {}
      throw new Error(message);
    }

    const ids = (await response.json()).data
      .map(m => m.id)
      .filter(isChatModel)
      .sort();

    if (!ids.length) throw new Error('No chat models returned');

    await browser.storage.local.set({ modelSuggestions: ids });
    populateSuggestions(ids);
    showToast(`Loaded ${ids.length} models — click the field to pick one`, 'success');
  } catch (err) {
    showToast(`Could not load models: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Load from Groq';
  }
});

loadSettings();
