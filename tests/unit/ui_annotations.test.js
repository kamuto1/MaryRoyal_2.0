/** Owner browser annotations: centre the welfare popup and align the More tab. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');

describe('Owner UI annotations', () => {
  it('shows the welfare totals and recent contributions in their own sections', () => {
    const html = read('src/views/welfare/index.njk');
    expect(html).toContain('class="stat-row"');
    expect(html).toContain('Total Contributions');
    expect(html).toContain('Outstanding Loans');
    expect(html).toContain('id="contributions"');
  });

  it('lays out the More tab on the same row and alignment as the other tabs', () => {
    const css = read('src/public/css/style.css');
    const block = css.match(/\.bottom-tabs label\.more-tab \{[\s\S]*?\}/);
    expect(block).not.toBeNull();
    expect(block[0]).toContain('display: flex');
    expect(block[0]).toContain('flex-direction: column');
    expect(block[0]).toContain('align-items: center');
    expect(block[0]).toContain('justify-content: center');
  });

  it('offers Financial statements as a tab on the Director dashboard', () => {
    const html = read('src/views/dashboard/director.njk');
    const tabsBlock = html.match(/<nav class="tabs"[\s\S]*?<\/nav>/);
    expect(tabsBlock).not.toBeNull();
    expect(tabsBlock[0]).toContain('/finance/reports');
    expect(tabsBlock[0]).toContain('Financial statements');
  });

  it('omits username, phone, salary and KRA columns from the staff directory', () => {
    const html = read('src/views/staff/list.njk');
    const header = html.match(/<thead>[\s\S]*?<\/thead>/);
    expect(header).not.toBeNull();
    for (const column of ['Username', 'Phone', 'Basic Salary', 'KRA PIN', 'Email']) {
      expect(header[0], `${column} column must be removed`).not.toContain(`<th>${column}</th>`);
    }
    expect(header[0]).toContain('<th>Full Name</th>');
  });

  it('gives the staff directory a branded header and tinted row styling', () => {
    const html = read('src/views/staff/list.njk');
    const css = read('public/css/style.css');
    expect(html).toContain('class="staff-directory-table stack-cards"');
    expect(css).toMatch(/\.staff-directory-table thead th \{[\s\S]*?background: var\(--accent-700\)/);
    expect(css).toContain('.staff-directory-table tbody tr:nth-child(even)');
  });

  it('places Academics after People in the Director sidebar', () => {
    const nav = read('src/views/partials/nav.njk');
    const directorGroups = nav.split("{% elif role == 'director' %}")[1]
      .split("{% elif role == 'secretary' %}")[0];
    const labels = [...directorGroups.matchAll(/\{ label: '([^']+)'/g)].map((match) => match[1]);
    expect(labels.slice(0, 4)).toEqual(['Overview', 'People', 'Academics', 'School operations']);
  });

  it('keeps welfare, pilot feedback, support, and diary after primary navigation', () => {
    const nav = read('src/views/partials/nav.njk');
    const cases = [
      {
        start: "{% elif role == 'director' %}",
        end: "{% elif role == 'secretary' %}",
        links: ['/welfare', '/pilot', '/support', '/diary']
      },
      {
        start: "{% elif role == 'head_teacher' %}",
        end: "{% elif role == 'deputy' %}",
        links: ['/welfare/member', '/pilot', '/support', '/diary']
      },
      {
        start: "{% if role in ['teacher', 'senior_teacher'] %}",
        end: "{% elif role == 'non_teaching_staff' %}",
        links: ['/welfare/member', '/support', '/diary']
      },
      {
        start: "{% elif role == 'parent' %}",
        end: '{% endif %}',
        links: ['/support', '/diary']
      }
    ];

    for (const { start, end, links } of cases) {
      const block = nav.slice(nav.indexOf(start), nav.indexOf(end, nav.indexOf(start) + start.length));
      const moreStart = block.lastIndexOf("{ label: 'More', items: [");
      expect(moreStart, `${start} has a trailing More group`).toBeGreaterThan(-1);
      const more = block.slice(moreStart, block.indexOf('] %}', moreStart));
      let previousIndex = -1;
      for (const href of links) {
        const index = more.indexOf(`href: '${href}'`);
        expect(index, `${href} is in the trailing More group`).toBeGreaterThan(previousIndex);
        previousIndex = index;
      }
    }
  });

  it('presents anonymous feedback as a message with a separate right-aligned action', () => {
    const html = read('src/views/feedback/manage.njk');
    const css = read('public/css/style.css');
    expect(html).toContain('feedback-card__sender');
    expect(html).toContain('feedback-card__message');
    expect(html.indexOf('feedback-card__footer')).toBeGreaterThan(html.indexOf('feedback-card__message'));
    expect(css).toContain('.feedback-card__footer');
    expect(css).toMatch(/\.feedback-card__footer \{[\s\S]*?justify-content: flex-end/);
    expect(css).toContain('background: var(--accent-50)');
  });

  it('uses a responsive branded login split layout and password visibility toggle', () => {
    const html = read('src/views/auth/login.njk');
    expect(html).toContain('data-password-toggle');
    expect(html).toContain('password-field');
    expect(html).toContain('Nurturing Excellence Through CBE');
    expect(html).toContain('Welcome back');
    const css = read('src/public/css/style.css');
    const wrap = css.match(/\.auth-login \{[\s\S]*?\}/);
    expect(wrap).not.toBeNull();
    expect(wrap[0]).toContain('grid-template-columns');
    expect(css).toContain('@media (max-width: 760px)');
    expect(css).toContain('.password-toggle');
    expect(read('src/public/js/app.js')).toContain('data-password-toggle');
  });

  it('uses the official royal blue and white as the primary school colors', () => {
    const css = read('public/css/style.css');
    expect(css).toContain('--accent-600: #002EA8');
    expect(css).toContain('--bg-primary: #FFFFFF');
  });

  it('uses a working boxed back link on the timetable view', () => {
    const html = read('src/views/timetable/view.njk');
    expect(html).toContain('href="/classes" class="back-link timetable-back-link"');
    expect(html).toContain('Back to Classes');
  });

  it('searches learners by name when linking a parent account', () => {
    const html = read('src/views/auth/create-parent.njk');
    expect(html).toContain('learner_search');
    expect(html).toContain('datalist');
    expect(html).toContain('type="hidden" id="admission_no"');
    expect(read('src/routes/account-reset.js')).toContain('/learners/search');
  });

  it('removes the Expected Total column from fee balances', () => {
    const html = read('src/views/finance/balances.njk');
    const head = html.match(/<thead>[\s\S]*?<\/thead>/);
    expect(head[0]).not.toContain('Expected Total');
    expect(html).toContain('colspan="7"');
  });

  it('uses the school contact details on the receipt', () => {
    const html = read('src/views/finance/receipt.njk');
    expect(html).toContain('0718 216374');
    expect(html).toContain('maryroyalschool81@gmail.com');
    expect(html).not.toContain('+254 700 000 000');
  });

  it('offers a whole-school daily attendance download and shows absent counts', () => {
    const classes = read('src/views/classes/list.njk');
    expect(classes).toContain('/attendance/daily-register/download?format=print');
    const print = read('src/views/attendance/daily-register-print.njk');
    expect(print).toContain('{{ c.absent }}');
  });

  it('offers fee sections on the payment form and stores them', () => {
    const html = read('src/views/finance/record-payment.njk');
    for (const section of ['tuition', 'uniform', 'food']) expect(html).toContain(section);
    expect(html).toContain('fee_section');
    expect(read('src/routes/finance.js')).toContain('fee_section');
  });

  it('removes statutory columns and adds a back button on payroll', () => {
    const html = read('src/views/payroll/list.njk');
    const head = html.match(/<thead>[\s\S]*?<\/thead>/);
    for (const column of ['KRA PIN', 'NSSF No', 'SHA No', 'Allowances']) {
      expect(head[0], `${column} must be removed`).not.toContain(column);
    }
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('colspan="7"');
  });

  it('shows a bounded responsive blurred side navigation sheet', () => {
    const css = read('public/css/style.css');
    const sheet = css.match(/\.nav-sheet \{[\s\S]*?\}/);
    const panel = css.match(/\.nav-sheet-panel \{[\s\S]*?\}/);
    expect(sheet[0]).toContain('backdrop-filter: blur(');
    expect(sheet[0]).toContain('inset: var(--topbar-h) 0 0');
    expect(panel[0]).toContain('width: min(78vw, 280px)');
    expect(panel[0]).toContain('max-width: 280px');
    expect(panel[0]).toContain('inset: 0 0 0 auto');
  });

  it('uses BoardUI stat tiles on the welfare member limits card', () => {
    const html = read('src/views/welfare/member.njk');
    const limits = html.match(/<section class="card"[^>]*>[\s\S]*?Maximum You Can Apply For[\s\S]*?<\/section>/);
    expect(limits).not.toBeNull();
    expect(limits[0]).toContain('class="stat"');
    expect(limits[0]).toContain('var(--accent-600)');
  });
});
