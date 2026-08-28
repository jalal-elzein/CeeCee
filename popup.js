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
  const settings = await browser.storage.local.get(['apiKey', 'model', 'columns', 'profile']);
  const model = resolveModel(settings.model);
  // Groq retires models, so a value saved months ago may no longer be callable.
  // Rewrite it here rather than failing the extraction with an opaque API error.
  if (settings.model !== model) {
    await browser.storage.local.set({ model });
  }
  return { ...settings, model };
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

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function infoRow(label, children, wrap) {
  const row = el('div', wrap ? 'info-row info-row-wrap' : 'info-row');
  row.appendChild(el('span', 'info-row-label', label));
  const value = el('span', 'info-row-value');
  (Array.isArray(children) ? children : [children])
    .filter(Boolean)
    .forEach(c => value.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
  row.appendChild(value);
  return row;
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
      model,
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
      ? el('span', 'info-badge badge-recruiter', 'Recruiter')
      : ci.isRecruiter === false
      ? el('span', 'info-badge badge-employer', 'Direct Employer')
      : el('span', 'info-badge badge-neutral', 'Unknown');

    const natureBadge = {
      'IT Services':          () => el('span', 'info-badge badge-it-services', 'IT Services'),
      'Own Product/Platform': () => el('span', 'info-badge badge-product', 'Own Product / Platform'),
      'Mix':                  () => el('span', 'info-badge badge-neutral', 'IT Services + Product'),
    }[ci.companyNature]?.() || el('span', 'info-badge badge-neutral', 'Unclear');

    companyInfoEl.textContent = '';
    if (ci.summary) companyInfoEl.appendChild(el('p', 'company-summary', ci.summary));
    companyInfoEl.appendChild(infoRow('Type', recruiterBadge));
    if (ci.industry) companyInfoEl.appendChild(infoRow('Industry', ci.industry));
    companyInfoEl.appendChild(infoRow('Nature', natureBadge));
    document.getElementById('sectionCompanyInfo').style.display = '';
  } else {
    document.getElementById('sectionCompanyInfo').style.display = 'none';
  }

  // Position Info
  const pi = data.positionInfo;
  const posInfoEl = document.getElementById('resPosInfo');
  if (pi && (pi.aiVsML !== 'Unclear' || pi.appliedVsResearch !== 'Unclear')) {
    const aiMLBadge = {
      'AI Engineering': () => el('span', 'info-badge badge-ai', 'AI Engineering'),
      'Classical ML':   () => el('span', 'info-badge badge-ml', 'Classical ML'),
      'Mix':            () => el('span', 'info-badge badge-neutral', 'AI + Classical ML'),
    }[pi.aiVsML]?.() || el('span', 'info-badge badge-neutral', 'Unclear');

    const appResBadge = {
      'Applied':   () => el('span', 'info-badge badge-applied', 'Applied'),
      'Research':  () => el('span', 'info-badge badge-research', 'Research'),
      'Mix':       () => el('span', 'info-badge badge-neutral', 'Applied + Research'),
    }[pi.appliedVsResearch]?.() || el('span', 'info-badge badge-neutral', 'Unclear');

    const EDU_ORDER = { 'BSc': 1, 'MSc': 2, 'PhD': 3 };
    const eduBadge = level => level ? el('span', 'info-badge badge-neutral', level) : null;
    const eduCompare = (required, suffix) => {
      if (!profile?.education || !required) return null;
      const meets = (EDU_ORDER[profile.education] || 0) >= (EDU_ORDER[required] || 0);
      const color = meets ? '#057642' : (suffix === 'min' ? '#b71c1c' : '#c37d16');
      const node = el('span', null, `${meets ? '✓' : '✗'} you: ${profile.education}`);
      node.style.cssText = `font-size:11px;font-weight:600;color:${color}`;
      return node;
    };

    const reqPills = (items, profileList) => {
      if (!items?.length) return [];
      const mySet = new Set(parseProfileList(profileList || '').map(s => s.toLowerCase()));
      const hasProfile = !!profileList;
      const pills = [];
      items.forEach((item, i) => {
        if (i) pills.push(' ');
        if (!hasProfile) {
          pills.push(el('span', 'info-badge badge-neutral', item));
          return;
        }
        const has = mySet.has(item.toLowerCase().trim());
        const pill = el('span', 'info-badge', `${item} ${has ? '✓' : '✗'}`);
        pill.style.background = has ? '#e8f5e9' : '#fdecea';
        pill.style.color = has ? '#057642' : '#b71c1c';
        pills.push(pill);
      });
      return pills;
    };

    const clearancePills = reqPills(pi.clearances, profile?.clearances);
    const certPills = reqPills(pi.certifications, profile?.certifications);

    posInfoEl.textContent = '';
    if (clearancePills.length) posInfoEl.appendChild(infoRow('Clearances', clearancePills, true));
    if (certPills.length) posInfoEl.appendChild(infoRow('Certifications', certPills, true));
    if (pi.minEducation) {
      posInfoEl.appendChild(infoRow('Min. Education',
        [eduBadge(pi.minEducation), eduCompare(pi.minEducation, 'min')]));
    }
    if (pi.preferredEducation) {
      posInfoEl.appendChild(infoRow('Pref. Education',
        [eduBadge(pi.preferredEducation), eduCompare(pi.preferredEducation, 'pref')]));
    }
    if (pi.yearsRequired) {
      const row = el('div', 'info-row');
      row.appendChild(el('span', 'info-row-label', 'Experience'));
      row.appendChild(el('span', 'info-row-value', pi.yearsRequired));
      if (profile?.years != null && pi.minYearsRequired != null) {
        const meets = profile.years >= pi.minYearsRequired;
        const note = el('span', null, ` ${meets ? '✓' : '✗'} you: ${profile.years} yr`);
        note.style.cssText = `font-size:11px;font-weight:600;color:${meets ? '#057642' : '#b71c1c'}`;
        row.appendChild(note);
      }
      posInfoEl.appendChild(row);
    }
    posInfoEl.appendChild(infoRow('Focus', aiMLBadge));
    posInfoEl.appendChild(infoRow('Nature', appResBadge));
    document.getElementById('sectionPositionInfo').style.display = '';
  } else {
    document.getElementById('sectionPositionInfo').style.display = 'none';
  }

  // Summary
  const summaryEl = document.getElementById('resSummary');
  summaryEl.textContent = '';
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
      let valueEl;
      if (val === true)                           valueEl = el('span', 'benefit-value status-yes', 'Yes');
      else if (val === false)                     valueEl = el('span', 'benefit-value status-no', 'No');
      else if (val === null || val === undefined) valueEl = el('span', 'benefit-value status-unknown', '—');
      else                                        valueEl = el('span', 'benefit-value', String(val));
      const row = el('div', 'benefit-row');
      row.appendChild(el('span', 'benefit-label', label));
      row.appendChild(valueEl);
      return row;
    };

    const rows = el('div', 'benefit-rows');
    rows.appendChild(bRow('Medical Insurance', b.medicalInsurance));
    rows.appendChild(bRow('Visa Sponsorship', b.visaSponsorship));
    rows.appendChild(bRow('Holidays', b.holidays));
    rows.appendChild(bRow('Pension', b.pension));
    rows.appendChild(bRow('Personal Growth', b.personalGrowth));

    const misc = b.misc || [];
    if (misc.length) {
      const miscEl = el('div', 'benefit-misc');
      misc.forEach(m => miscEl.appendChild(el('span', 'benefit-tag', m)));
      rows.appendChild(miscEl);
    }

    benefitsEl.textContent = '';
    benefitsEl.appendChild(rows);
    document.getElementById('sectionBenefits').style.display = '';
  } else {
    document.getElementById('sectionBenefits').style.display = 'none';
  }

  // Keyword-scan (||) columns as pill groups
  const rowTagsEl = document.getElementById('resRowTags');
  rowTagsEl.textContent = '';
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

      const group = el('div', 'skills-group');
      group.appendChild(el('div', 'skills-label', name));
      const tagsEl = el('div', 'skills-tags');
      tags.forEach(t => {
        const cls = profileSet
          ? (profileSet.has(t.toLowerCase()) ? 'skill-tag-scan' : 'skill-tag-missing')
          : 'skill-tag-scan';
        tagsEl.appendChild(el('span', `skill-tag ${cls}`, t));
      });
      group.appendChild(tagsEl);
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

  const container = document.getElementById('resMatchScore');
  container.textContent = '';

  const bar = (label, v, detail) => {
    const pct = Math.round(v * 100);
    const color = scoreColor(v);

    const row = el('div', 'score-row');
    row.appendChild(el('span', 'score-label', label));

    const wrap = el('div', 'score-bar-wrap');
    const fill = el('div', 'score-bar');
    fill.style.width = `${pct}%`;
    fill.style.background = color;
    wrap.appendChild(fill);
    row.appendChild(wrap);

    const value = el('span', 'score-value', detail);
    value.style.color = color;
    row.appendChild(value);

    container.appendChild(row);
  };

  if (scores.clearances)           bar('Clearances',     scores.clearances.score,     `${scores.clearances.matched} / ${scores.clearances.total}`);
  if (scores.education != null)    bar('Education',      scores.education,              scores.education === 1 ? 'Meets min.' : 'Below min.');
  if (scores.certifications)       bar('Certifications', scores.certifications.score,  `${scores.certifications.matched} / ${scores.certifications.total}`);
  if (scores.abilities != null)    bar('Abilities',      scores.abilities / 10,         `${scores.abilities} / 10`);
  if (scores.years != null)        bar('Experience',     scores.years,                   `${Math.round(scores.years * 100)}%`);
  if (scores.technologies)         bar('Technologies',   scores.technologies.score,    `${scores.technologies.matched} / ${scores.technologies.total}`);
  if (scores.skills)               bar('Skills',         scores.skills.score,           `${scores.skills.matched} / ${scores.skills.total}`);

  if (scores.overall != null) {
    const overall = el('div', 'score-overall');
    overall.appendChild(el('span', 'score-overall-label', 'Overall'));
    const value = el('span', 'score-overall-value', `${Math.round(scores.overall * 100)}%`);
    value.style.color = scoreColor(scores.overall);
    overall.appendChild(value);
    container.appendChild(overall);
  }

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
