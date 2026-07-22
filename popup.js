let lastExtractedData = null;

const CACHE_TTL = 30 * 60 * 1000; // 30 minutes

function getJobId(url) {
  if (!url) return null;
  const viewMatch = url.match(/\/jobs\/view\/(\d+)/);
  if (viewMatch) return viewMatch[1];
  const paramMatch = url.match(/[?&]currentJobId=(\d+)/);
  if (paramMatch) return paramMatch[1];
  return null;
}

async function getCached(jobId) {
  if (!jobId) return null;
  const { jobCache } = await browser.storage.local.get('jobCache');
  const entry = jobCache?.[jobId];
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) return null;
  return entry;
}

async function setCached(jobId, data) {
  if (!jobId) return;
  try {
    const { jobCache } = await browser.storage.local.get('jobCache');
    const cache = jobCache || {};
    cache[jobId] = { data, timestamp: Date.now() };
    await browser.storage.local.set({ jobCache: cache });
  } catch {}
}

async function pruneCache() {
  const { jobCache } = await browser.storage.local.get('jobCache');
  if (!jobCache) return;
  const now = Date.now();
  let changed = false;
  for (const key of Object.keys(jobCache)) {
    if (now - jobCache[key].timestamp > CACHE_TTL) {
      delete jobCache[key];
      changed = true;
    }
  }
  if (changed) await browser.storage.local.set({ jobCache });
}

async function getSettings() {
  return browser.storage.local.get(['apiKey', 'model', 'columns', 'profile']);
}

function parseColumnDefs(raw) {
  if (!raw) return [];
  return raw.split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      // @directive — e.g. "Job Link @url"
      const atIdx = line.lastIndexOf(' @');
      if (atIdx !== -1) {
        const name = line.slice(0, atIdx).trim();
        const directive = line.slice(atIdx + 2).trim();
        return { name, directive, values: null, matchMode: false };
      }
      // || keyword scan with alias groups
      const doublePipe = line.indexOf('||');
      if (doublePipe !== -1) {
        const name = line.slice(0, doublePipe).trim();
        const groups = line.slice(doublePipe + 2).split(',').map(entry => {
          entry = entry.trim();
          if (!entry) return null;
          const arrowIdx = entry.indexOf('>');
          if (arrowIdx !== -1) {
            const patterns = entry.slice(0, arrowIdx).split('/').map(p => p.trim()).filter(Boolean);
            const output = entry.slice(arrowIdx + 1).trim();
            return patterns.length && output ? { patterns, output } : null;
          }
          const patterns = entry.split('/').map(p => p.trim()).filter(Boolean);
          return patterns.length ? { patterns, output: patterns[0] } : null;
        }).filter(Boolean);
        return { name, groups, matchMode: true, directive: null };
      }
      // | LLM with allowed values
      const pipe = line.indexOf('|');
      if (pipe !== -1) {
        const name = line.slice(0, pipe).trim();
        const values = line.slice(pipe + 1).split(',').map(v => v.trim()).filter(Boolean);
        return { name, values: values.length ? values : null, matchMode: false, directive: null };
      }
      return { name: line, values: null, matchMode: false, directive: null };
    });
}

async function getCurrentTab() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function isLinkedInJobPage(url) {
  return url && url.includes('linkedin.com/jobs/');
}

function showState(id) {
  document.querySelectorAll('.state').forEach(el => el.style.display = 'none');
  document.getElementById(id).style.display = '';
}

async function init() {
  pruneCache();

  const { apiKey, columns: rawColumns, profile } = await getSettings();
  if (!apiKey) {
    showState('stateNoKey');
    return;
  }

  const tab = await getCurrentTab();
  if (!isLinkedInJobPage(tab.url)) {
    showState('stateWrongPage');
    return;
  }

  const jobId = getJobId(tab.url);
  const cached = await getCached(jobId);
  if (cached) {
    const columnDefs = parseColumnDefs(rawColumns);
    lastExtractedData = cached.data;
    renderResults(cached.data, columnDefs, profile);
    showCacheNotice(Date.now() - cached.timestamp);
    showState('stateResults');
    return;
  }

  showState('stateReady');
}

async function extract(forceRefresh = false) {
  showState('stateLoading');

  try {
    const { apiKey, model, columns: rawColumns, profile } = await getSettings();
    if (!apiKey) throw new Error('API key not configured');

    const columnDefs = parseColumnDefs(rawColumns);
    const tab = await getCurrentTab();
    const jobId = getJobId(tab.url);

    let content, jobText, jobUrl;
    try {
      const result = await browser.tabs.sendMessage(tab.id, { action: 'extractJobContent' });
      content = result?.content;
      jobText = result?.jobText;
      jobUrl = result?.jobUrl;
    } catch {
      await browser.tabs.executeScript(tab.id, { file: 'content.js' });
      await new Promise(r => setTimeout(r, 300));
      const result = await browser.tabs.sendMessage(tab.id, { action: 'extractJobContent' });
      content = result?.content;
      jobText = result?.jobText;
      jobUrl = result?.jobUrl;
    }

    if (!content || content.trim().length < 50) {
      throw new Error('Could not extract content from this page. Try scrolling the job listing first.');
    }

    const response = await browser.runtime.sendMessage({
      action: 'extractWithClaude',
      content,
      apiKey,
      model: model || 'llama-3.3-70b-versatile',
      columnDefs,
      jobText,
      jobUrl,
      profile,
    });

    if (!response.success) throw new Error(response.error);

    lastExtractedData = response.data;
    await setCached(jobId, response.data);
    renderResults(response.data, columnDefs, profile);
    hideCacheNotice();
    showState('stateResults');

  } catch (err) {
    document.getElementById('errorMessage').textContent = err.message;
    showState('stateError');
  }
}

function renderResults(data, columnDefs, profile) {
  document.getElementById('resTitle').textContent = data.title || '—';
  document.getElementById('resCompany').textContent = data.company || '—';

  const locEl = document.getElementById('resLocation');
  locEl.textContent = data.location || '';
  locEl.style.display = data.location ? '' : 'none';

  const typeEl = document.getElementById('resType');
  typeEl.textContent = data.employmentType || '';
  typeEl.style.display = data.employmentType ? '' : 'none';

  const levelEl = document.getElementById('resLevel');
  levelEl.textContent = data.experienceLevel || '';
  levelEl.style.display = data.experienceLevel ? '' : 'none';

  const salaryEl = document.getElementById('resSalary');
  salaryEl.textContent = data.salary || '';
  salaryEl.style.display = data.salary ? '' : 'none';

  // Match Score
  renderMatchScores(data.matchScores);

  // Company Info
  const ci = data.companyInfo;
  const companyInfoEl = document.getElementById('resCompanyInfo');
  if (ci) {
    const recruiterBadge = ci.isRecruiter === true
      ? '<span class="info-badge badge-recruiter">Recruiter</span>'
      : ci.isRecruiter === false
      ? '<span class="info-badge badge-employer">Direct Employer</span>'
      : '<span class="info-badge badge-neutral">Unknown</span>';

    const natureBadge = {
      'IT Services':          '<span class="info-badge badge-it-services">IT Services</span>',
      'Own Product/Platform': '<span class="info-badge badge-product">Own Product / Platform</span>',
      'Mix':                  '<span class="info-badge badge-neutral">IT Services + Product</span>',
    }[ci.companyNature] || '<span class="info-badge badge-neutral">Unclear</span>';

    companyInfoEl.innerHTML = `
      ${ci.summary ? `<p class="company-summary">${escHtml(ci.summary)}</p>` : ''}
      <div class="info-row"><span class="info-row-label">Type</span><span class="info-row-value">${recruiterBadge}</span></div>
      ${ci.industry ? `<div class="info-row"><span class="info-row-label">Industry</span><span class="info-row-value">${escHtml(ci.industry)}</span></div>` : ''}
      <div class="info-row"><span class="info-row-label">Nature</span><span class="info-row-value">${natureBadge}</span></div>`;
    document.getElementById('sectionCompanyInfo').style.display = '';
  } else {
    document.getElementById('sectionCompanyInfo').style.display = 'none';
  }

  // Position Info
  const pi = data.positionInfo;
  const posInfoEl = document.getElementById('resPosInfo');
  if (pi && (pi.aiVsML !== 'Unclear' || pi.appliedVsResearch !== 'Unclear')) {
    const aiMLBadge = {
      'AI Engineering': '<span class="info-badge badge-ai">AI Engineering</span>',
      'Classical ML':   '<span class="info-badge badge-ml">Classical ML</span>',
      'Mix':            '<span class="info-badge badge-neutral">AI + Classical ML</span>',
    }[pi.aiVsML] || '<span class="info-badge badge-neutral">Unclear</span>';

    const appResBadge = {
      'Applied':   '<span class="info-badge badge-applied">Applied</span>',
      'Research':  '<span class="info-badge badge-research">Research</span>',
      'Mix':       '<span class="info-badge badge-neutral">Applied + Research</span>',
    }[pi.appliedVsResearch] || '<span class="info-badge badge-neutral">Unclear</span>';

    const EDU_ORDER = { 'BSc': 1, 'MSc': 2, 'PhD': 3 };
    const eduBadge = level => level ? `<span class="info-badge badge-neutral">${escHtml(level)}</span>` : '';
    const eduCompare = (required, suffix) => {
      if (!profile?.education || !required) return '';
      const meets = (EDU_ORDER[profile.education] || 0) >= (EDU_ORDER[required] || 0);
      const color = meets ? '#057642' : (suffix === 'min' ? '#b71c1c' : '#c37d16');
      return ` <span style="font-size:11px;color:${color};font-weight:600">${meets ? '✓' : '✗'} you: ${profile.education}</span>`;
    };

    const reqPills = (items, profileList) => {
      if (!items?.length) return '';
      const mySet = new Set(parseProfileList(profileList || '').map(s => s.toLowerCase()));
      const hasProfile = !!profileList;
      return items.map(item => {
        if (!hasProfile) return `<span class="info-badge badge-neutral">${escHtml(item)}</span>`;
        const has = mySet.has(item.toLowerCase().trim());
        return `<span class="info-badge" style="background:${has ? '#e8f5e9' : '#fdecea'};color:${has ? '#057642' : '#b71c1c'}">${escHtml(item)} ${has ? '✓' : '✗'}</span>`;
      }).join(' ');
    };

    const clearancePills = reqPills(pi.clearances, profile?.clearances);
    const certPills = reqPills(pi.certifications, profile?.certifications);
    const clearancesHtml = clearancePills
      ? `<div class="info-row info-row-wrap"><span class="info-row-label">Clearances</span><span class="info-row-value">${clearancePills}</span></div>`
      : '';
    const certificationsHtml = certPills
      ? `<div class="info-row info-row-wrap"><span class="info-row-label">Certifications</span><span class="info-row-value">${certPills}</span></div>`
      : '';

    const minEduHtml = pi.minEducation
      ? `<div class="info-row"><span class="info-row-label">Min. Education</span><span class="info-row-value">${eduBadge(pi.minEducation)}${eduCompare(pi.minEducation, 'min')}</span></div>`
      : '';
    const prefEduHtml = pi.preferredEducation
      ? `<div class="info-row"><span class="info-row-label">Pref. Education</span><span class="info-row-value">${eduBadge(pi.preferredEducation)}${eduCompare(pi.preferredEducation, 'pref')}</span></div>`
      : '';

    let yearsHtml = '';
    if (pi.yearsRequired) {
      let yearsValue = `<span class="info-row-value">${escHtml(pi.yearsRequired)}</span>`;
      if (profile?.years != null && pi.minYearsRequired != null) {
        const meets = profile.years >= pi.minYearsRequired;
        const color = meets ? '#057642' : '#b71c1c';
        yearsValue += ` <span style="font-size:11px;color:${color};font-weight:600">${meets ? '✓' : '✗'} you: ${profile.years} yr</span>`;
      }
      yearsHtml = `<div class="info-row"><span class="info-row-label">Experience</span>${yearsValue}</div>`;
    }

    posInfoEl.innerHTML = `
      ${clearancesHtml}
      ${certificationsHtml}
      ${minEduHtml}
      ${prefEduHtml}
      ${yearsHtml}
      <div class="info-row"><span class="info-row-label">Focus</span><span class="info-row-value">${aiMLBadge}</span></div>
      <div class="info-row"><span class="info-row-label">Nature</span><span class="info-row-value">${appResBadge}</span></div>`;
    document.getElementById('sectionPositionInfo').style.display = '';
  } else {
    document.getElementById('sectionPositionInfo').style.display = 'none';
  }

  // Summary
  const summaryEl = document.getElementById('resSummary');
  summaryEl.innerHTML = '';
  if (data.summary?.length) {
    data.summary.forEach(item => {
      const li = document.createElement('li');
      li.textContent = item;
      summaryEl.appendChild(li);
    });
    document.getElementById('sectionSummary').style.display = '';
  } else {
    document.getElementById('sectionSummary').style.display = 'none';
  }

  // Benefits
  const b = data.benefits;
  const benefitsEl = document.getElementById('resBenefits');
  if (b) {
    const bRow = (label, val) => {
      let valueHtml;
      if (val === true)                      valueHtml = '<span class="benefit-value status-yes">Yes</span>';
      else if (val === false)                valueHtml = '<span class="benefit-value status-no">No</span>';
      else if (val === null || val === undefined) valueHtml = '<span class="benefit-value status-unknown">—</span>';
      else                                   valueHtml = `<span class="benefit-value">${escHtml(String(val))}</span>`;
      return `<div class="benefit-row"><span class="benefit-label">${label}</span>${valueHtml}</div>`;
    };
    const miscTags = (b.misc || [])
      .map(m => `<span class="benefit-tag">${escHtml(m)}</span>`).join('');
    benefitsEl.innerHTML = `
      <div class="benefit-rows">
        ${bRow('Medical Insurance', b.medicalInsurance)}
        ${bRow('Visa Sponsorship', b.visaSponsorship)}
        ${bRow('Holidays', b.holidays)}
        ${bRow('Pension', b.pension)}
        ${bRow('Personal Growth', b.personalGrowth)}
        ${miscTags ? `<div class="benefit-misc">${miscTags}</div>` : ''}
      </div>`;
    document.getElementById('sectionBenefits').style.display = '';
  } else {
    document.getElementById('sectionBenefits').style.display = 'none';
  }

  // Keyword-scan (||) columns as pill groups
  const rowTagsEl = document.getElementById('resRowTags');
  rowTagsEl.innerHTML = '';
  const matchCols = (columnDefs || []).filter(d => d.matchMode);
  if (matchCols.length) {
    matchCols.forEach(({ name }) => {
      const raw = data._row?.[name] || '';
      const tags = raw.split(',').map(v => v.trim()).filter(Boolean);
      if (!tags.length) return;

      // Find the corresponding profile list for this column
      const colKey = name.toLowerCase();
      const profileRaw = colKey.includes('tech') ? profile?.technologies
                       : colKey.includes('skill') ? profile?.skills
                       : null;
      const profileSet = profileRaw
        ? new Set(parseProfileList(profileRaw).map(s => s.toLowerCase()))
        : null;

      const group = document.createElement('div');
      group.className = 'skills-group';
      group.innerHTML = `
        <div class="skills-label">${escHtml(name)}</div>
        <div class="skills-tags">
          ${tags.map(t => {
            const cls = profileSet
              ? (profileSet.has(t.toLowerCase()) ? 'skill-tag-scan' : 'skill-tag-missing')
              : 'skill-tag-scan';
            return `<span class="skill-tag ${cls}">${escHtml(t)}</span>`;
          }).join('')}
        </div>`;
      rowTagsEl.appendChild(group);
    });
  }
  document.getElementById('sectionRowTags').style.display = rowTagsEl.children.length ? '' : 'none';

  // Row copy button visibility
  const hasColumns = columnDefs && columnDefs.length > 0;
  document.getElementById('copyRowBtn').style.display = hasColumns ? '' : 'none';
  document.getElementById('noColumnsNotice').style.display = hasColumns ? 'none' : '';
}

function parseProfileList(str) {
  return (str || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean);
}

function renderMatchScores(scores) {
  const section = document.getElementById('sectionMatchScore');
  if (!scores || !Object.keys(scores).length) { section.style.display = 'none'; return; }

  const scoreColor = v => v >= 0.7 ? '#057642' : v >= 0.4 ? '#c37d16' : '#767676';

  const bar = (label, v, detail) => {
    const pct = Math.round(v * 100);
    const color = scoreColor(v);
    return `<div class="score-row">
      <span class="score-label">${escHtml(label)}</span>
      <div class="score-bar-wrap"><div class="score-bar" style="width:${pct}%;background:${color}"></div></div>
      <span class="score-value" style="color:${color}">${escHtml(detail)}</span>
    </div>`;
  };

  let html = '';
  if (scores.clearances)           html += bar('Clearances',     scores.clearances.score,     `${scores.clearances.matched} / ${scores.clearances.total}`);
  if (scores.education != null)    html += bar('Education',      scores.education,              scores.education === 1 ? 'Meets min.' : 'Below min.');
  if (scores.certifications)       html += bar('Certifications', scores.certifications.score,  `${scores.certifications.matched} / ${scores.certifications.total}`);
  if (scores.abilities != null)    html += bar('Abilities',      scores.abilities / 10,         `${scores.abilities} / 10`);
  if (scores.years != null)        html += bar('Experience',     scores.years,                   `${Math.round(scores.years * 100)}%`);
  if (scores.technologies)         html += bar('Technologies',   scores.technologies.score,    `${scores.technologies.matched} / ${scores.technologies.total}`);
  if (scores.skills)               html += bar('Skills',         scores.skills.score,           `${scores.skills.matched} / ${scores.skills.total}`);

  if (scores.overall != null) {
    const pct = Math.round(scores.overall * 100);
    const color = scoreColor(scores.overall);
    html += `<div class="score-overall">
      <span class="score-overall-label">Overall</span>
      <span class="score-overall-value" style="color:${color}">${pct}%</span>
    </div>`;
  }

  document.getElementById('resMatchScore').innerHTML = html;
  section.style.display = '';
}

function showCacheNotice(ageMs) {
  const min = Math.floor(ageMs / 60000);
  const label = min < 1 ? 'just now' : `${min} min ago`;
  document.getElementById('cacheAge').textContent = label;
  document.getElementById('cacheNotice').style.display = '';
}

function hideCacheNotice() {
  document.getElementById('cacheNotice').style.display = 'none';
}

function escHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function sanitizeCell(val) {
  if (val == null) return '';
  return String(val).replace(/\t/g, ' ').replace(/\r?\n/g, ' ').trim();
}

async function copyRow() {
  if (!lastExtractedData) return;
  const { columns: rawColumns } = await getSettings();
  const columnDefs = parseColumnDefs(rawColumns);
  if (!columnDefs.length) {
    browser.runtime.openOptionsPage();
    return;
  }

  const row = lastExtractedData._row || {};
  const tsv = columnDefs.map(({ name }) => sanitizeCell(row[name])).join('\t');

  await navigator.clipboard.writeText(tsv);
  const btn = document.getElementById('copyRowBtn');
  btn.textContent = '✅ Copied!';
  setTimeout(() => { btn.textContent = '📋 Copy as Row'; }, 2000);
}

// Event listeners
document.getElementById('extractBtn').addEventListener('click', () => extract());
document.getElementById('retryBtn').addEventListener('click', () => extract());
document.getElementById('reExtractBtn').addEventListener('click', () => extract(true));

document.getElementById('settingsBtn').addEventListener('click', () => {
  browser.runtime.openOptionsPage();
});

document.getElementById('openOptionsBtn').addEventListener('click', () => {
  browser.runtime.openOptionsPage();
});

document.getElementById('copyRowBtn').addEventListener('click', copyRow);

document.getElementById('noColumnsLink').addEventListener('click', (e) => {
  e.preventDefault();
  browser.runtime.openOptionsPage();
});

document.getElementById('copyJsonBtn').addEventListener('click', async () => {
  if (!lastExtractedData) return;
  const { _row, ...rest } = lastExtractedData;
  await navigator.clipboard.writeText(JSON.stringify(rest, null, 2));
  const btn = document.getElementById('copyJsonBtn');
  btn.textContent = '✅ Copied!';
  setTimeout(() => { btn.textContent = '{ } JSON'; }, 2000);
});

init();
