async function loadSettings() {
  const { apiKey, model, columns, profile } = await browser.storage.local.get(['apiKey', 'model', 'columns', 'profile']);
  if (apiKey) document.getElementById('apiKey').value = apiKey;
  if (model) document.getElementById('model').value = model;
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

loadSettings();
