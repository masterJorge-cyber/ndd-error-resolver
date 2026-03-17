import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import dotenv from 'dotenv';
import axios from 'axios';
import fs from 'fs';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORAGE_STATE_PATH = path.join(__dirname, 'storage_state.json');

/**
 * Utility for verbose logging and SSE streaming
 */
class Logger {
  private clients: any[] = [];
  private isBusy: boolean = false;

  setBusy(busy: boolean) {
    this.isBusy = busy;
    this.log(busy ? 'Worker started' : 'Worker idle', 'info');
  }

  addClient(id: number, res: any) {
    this.clients.push({ id, res });
  }

  removeClient(id: number) {
    this.clients = this.clients.filter(c => c.id !== id);
  }

  log(message: string, type: 'info' | 'error' | 'success' | 'warning' = 'info') {
    const logEntry = JSON.stringify({ 
      message, 
      type, 
      timestamp: new Date().toISOString(),
      isBusy: this.isBusy 
    });
    this.clients.forEach(client => client.res.write(`data: ${logEntry}\n\n`));
    console.log(`[${type.toUpperCase()}] ${message}`);
  }
}

const logger = new Logger();
let latestScreenshot: Buffer | null = null;

/**
 * Debugging utility to dump page structure
 */
async function dumpPageStructure(page: Page, stepName: string) {
  try {
    const elements = await page.evaluate(() => {
      const interactive = Array.from(document.querySelectorAll('button, input, a, select, [role="button"], .menu-item'));
      return interactive.map(el => {
        const style = window.getComputedStyle(el);
        const isWithinFiltro = !!el.closest('.filtro, #filtro, [class*="filtro"], [id*="filtro"]');
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          id: el.id,
          name: (el as any).name || '',
          text: el.textContent?.trim().substring(0, 50) || '',
          placeholder: (el as any).placeholder || '',
          classes: el.className,
          type: (el as any).type || '',
          display: style.display,
          visibility: style.visibility,
          isVisible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
          offsetTop: (el as HTMLElement).offsetTop,
          isWithinFiltro
        };
      });
    });
    
    const filePath = path.join(process.cwd(), 'page_structure.json');
    let currentData = {};
    if (fs.existsSync(filePath)) {
      try {
        currentData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (e) {}
    }
    (currentData as any)[stepName] = elements;
    fs.writeFileSync(filePath, JSON.stringify(currentData, null, 2));
    logger.log(`Page structure dumped for: ${stepName}`, 'info');
  } catch (e: any) {
    logger.log(`Failed to dump page structure: ${e.message}`, 'warning');
  }
}

/**
 * AuthManager handles the complex multi-stage login flow
 */
class AuthManager {
  static async login(page: Page) {
    logger.log('Checking authentication state...', 'info');
    
    // 1. Initial check - maybe we are already there
    const dashboardSelectors = [
      'a:has-text("Pesquis")',
      'a:has-text("Pesquisa")',
      'a:has-text("Pesquisar")',
      '.menu-item-pesquisa',
      '.fa-search',
      '.logout-button',
      'a:has-text("Sair")',
      '.user-profile',
      '.navbar-brand',
      '#header',
      '.main-header'
    ].join(', ');
    
    let dashboardDetected = await page.locator(dashboardSelectors).first().isVisible().catch(() => false);
    
    if (dashboardDetected) {
      logger.log('Already logged in (Dashboard detected). Skipping authentication.', 'success');
      return;
    }

    // 2. Navigate if needed or if we are on a blank page
    if (!page.url().includes('unisys.com.br') || page.url() === 'about:blank') {
      logger.log('Navigating to portal for authentication...', 'info');
      await page.goto('http://nfecd-gpa.unisys.com.br/eFormseMonitor/', { waitUntil: 'domcontentloaded' });
    } else {
      logger.log('Already on portal domain. Refreshing to ensure clean state...', 'info');
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
    
    // Wait for potential redirects
    logger.log('Waiting for page to stabilize...', 'info');
    await page.waitForTimeout(8000);
    await this.capture(page, 'Initial Navigation');

    // 3. Check again after navigation/redirects
    dashboardDetected = await page.locator(dashboardSelectors).isVisible().catch(() => false);
    if (dashboardDetected) {
      logger.log('Session restored after navigation. Skipping authentication.', 'success');
      return;
    }

    // 4. Detect current page using a race/wait approach
    const currentUrl = page.url();
    logger.log(`Detecting page state at: ${currentUrl}`, 'info');

    const microsoftSelector = 'input[type="email"], input[name="loginfmt"]';
    const monitorSelector = 'input[name="UserName"], #UserName';
    
    // Wait for any of the key elements to appear
    const state = await Promise.race([
      page.waitForSelector(dashboardSelectors, { timeout: 10000 }).then(() => 'dashboard'),
      page.waitForSelector(microsoftSelector, { timeout: 10000 }).then(() => 'microsoft'),
      page.waitForSelector(monitorSelector, { timeout: 10000 }).then(() => 'monitor'),
      new Promise(resolve => setTimeout(() => resolve('unknown'), 11000))
    ]);

    if (state === 'dashboard') {
      logger.log('Dashboard detected. Skipping authentication.', 'success');
      return;
    }

    if (state === 'microsoft' || currentUrl.includes('microsoftonline.com')) {
      logger.log(`Detected Microsoft Login Page: ${currentUrl}`, 'info');
      // Login 1: Email/Pass
      await this.waitAndFill(page, microsoftSelector, process.env.EMAIL!);
      await this.capture(page, 'Email Entered');
      await this.waitAndClick(page, 'input[type="submit"], #idSIButton9');
      
      await this.waitAndFill(page, 'input[type="password"], input[name="passwd"]', process.env.PASSWORD!);
      await this.capture(page, 'Password Entered');
      await this.waitAndClick(page, 'input[type="submit"], #idSIButton9');

      // Handle "Stay signed in?" or Intermediary Page
      try {
        logger.log('Handling intermediary "Continue" page...', 'info');
        await this.capture(page, 'Checking for Intermediary Page');
        await this.waitAndClick(page, 'input[type="submit"], #idSIButton9, button:has-text("Continuar")', 5000);
      } catch (e) {
        logger.log('Intermediary page not found or already bypassed.', 'warning');
      }
      
      // Wait for redirect to Monitor Login or Dashboard
      logger.log('Waiting for redirect after Stage 1...', 'info');
      await page.waitForTimeout(10000);
    } else if (state === 'monitor') {
      logger.log(`Detected Monitor Login Page: ${currentUrl}`, 'info');
    } else {
      logger.log(`Unknown page state at URL: ${currentUrl}. Proceeding with caution.`, 'warning');
    }

    // 5. Final check for Dashboard before Stage 2
    if (await page.locator(dashboardSelectors).isVisible().catch(() => false)) {
      logger.log('Dashboard reached after Stage 1. Skipping Stage 2.', 'success');
      return;
    }

    // Login 2: Monitor Credentials
    logger.log('Starting Auth Flow Stage 2: Monitor Login', 'info');
    await this.capture(page, 'Waiting for Monitor Login Form');
    
    const monitorUserSelector = 'input[name="UserName"], #UserName';
    try {
      await page.waitForSelector(monitorUserSelector, { state: 'visible', timeout: 10000 });
    } catch (e) {
      // If login form not found, check if we are already in
      if (await page.locator(dashboardSelectors).isVisible().catch(() => false)) {
        logger.log('Dashboard detected instead of login form. Skipping Stage 2.', 'success');
        return;
      }
      throw new Error('Monitor login form not found and Dashboard not detected.');
    }

    await this.waitAndFill(page, monitorUserSelector, process.env.MONITOR_USER!);
    await this.waitAndFill(page, 'input[name="Password"], #Password', process.env.MONITOR_PASSWORD!);
    await this.capture(page, 'Monitor Credentials Entered');
    
    // Updated selector to include "Entrar" text and common submit patterns
    await this.waitAndClick(page, 'button[type="submit"], #LoginButton, button:has-text("Entrar"), input[type="submit"][value="Entrar"]');

    logger.log('Waiting for session verification...', 'info');
    try {
      // Flexible Verification: Wait for URL change or common navigation elements
      // Increased timeout to 30s as requested
      await Promise.race([
        page.waitForURL(url => !url.href.includes('login'), { timeout: 30000 }),
        page.waitForSelector('.logout-button, .menu-icon, a:has-text("Sair"), .user-profile', { timeout: 30000 }),
        page.waitForSelector('a:has-text("Pesquis"), .menu-item-pesquisa, .fa-search', { timeout: 30000 })
      ]);

      // Handle Loading Overlay if present
      const loadingOverlay = '.loading-overlay, .spinner, #loading';
      if (await page.locator(loadingOverlay).isVisible()) {
        logger.log('Waiting for loading overlay to disappear...', 'info');
        await page.locator(loadingOverlay).waitFor({ state: 'hidden', timeout: 30000 });
      }

      await dumpPageStructure(page, 'Login_Complete');
      await this.capture(page, 'Login Complete');
      logger.log('Authentication successful. Saving session state.', 'success');
    } catch (e) {
      await this.capture(page, 'Login Timeout/Error');
      throw new Error('Failed to verify login success. Dashboard not detected.');
    }
    
    await page.context().storageState({ path: STORAGE_STATE_PATH });
  }

  static async capture(page: Page, step: string) {
    try {
      latestScreenshot = await page.screenshot({ type: 'jpeg', quality: 60 });
      logger.log(`Captured View: ${step}`, 'info');
    } catch (e) {
      // Ignore screenshot errors
    }
  }

  static async waitAndFill(page: Page, selector: string, value: string, timeout = 15000) {
    await page.waitForSelector(selector, { state: 'visible', timeout });
    await page.fill(selector, value);
  }

  static async waitAndClick(page: Page, selector: string, timeout = 15000) {
    await page.waitForSelector(selector, { state: 'visible', timeout });
    await page.click(selector);
  }
}

/**
 * Strategy Pattern for different RPA flows
 */
interface RPAStrategy {
  execute(page: Page, data: any): Promise<any>;
}

class DoubleAbortStrategy implements RPAStrategy {
  async execute(page: Page, data: { 
    note_fiscal: string, 
    days_back: number,
    fiscal_doc_no?: string,
    series_no?: string,
    status?: string,
    job?: string
  }) {
    const startTime = Date.now();
    logger.log(`Executing Double Abort Flow for Note: ${data.note_fiscal}`, 'info');
    await AuthManager.capture(page, 'Starting Strategy');

    const daysBack = data.days_back || 15;

    // 1. Navigate to Pesquisa - Resilient search
    // Refined selector to avoid matching the search button in the filter
    const pesquisaSelector = [
      '#sidebar a:has-text("Pesquisa")',
      '.main-sidebar a:has-text("Pesquisa")',
      'a.menu-link:has-text("Pesquisa")',
      '.menu-item-pesquisa',
      'nav a:has-text("Pesquisa")',
      'a:has-text("Pesquisa"):not(button)'
    ].join(', ');

    logger.log('Checking if already on Pesquisa page...', 'info');
    const isFilterVisible = await page.locator('input[name="StartDate"], #StartDate').isVisible().catch(() => false);
    
    if (!isFilterVisible) {
      logger.log('Navigating to Pesquisa page...', 'info');
      // Safety check: if we are on login page, re-authenticate
      if (page.url().includes('login') || await page.locator('input[name="UserName"], #UserName').isVisible().catch(() => false)) {
        logger.log('Detected login page during strategy execution. Re-authenticating...', 'warning');
        await AuthManager.login(page);
      }
      await AuthManager.waitAndClick(page, pesquisaSelector, 30000);
    } else {
      logger.log('Already on Pesquisa page. Skipping navigation.', 'info');
    }

    await dumpPageStructure(page, 'Search_Page_Loaded');
    await AuthManager.capture(page, 'Pesquisa Page Active');
    
    // 2. Fill Search Criteria
    logger.log('Filling search criteria...', 'info');
    
    // Initial scroll of the filter container to ensure it's active and visible
    await page.evaluate(() => {
      const container = document.querySelector('.filtro, #filtro, [class*="filtro"], [id*="filtro"]');
      if (container) {
        container.scrollTop = 0; 
      }
    });
    await page.mouse.wheel(0, -500); // Scroll up to start
    await page.waitForTimeout(500);

    // Helper to scroll and fill
    const scrollAndFill = async (selector: string, value: string, label: string) => {
      if (!value) return;
      const locator = page.locator(selector).first();
      
      try {
        await locator.waitFor({ state: 'attached', timeout: 15000 });
        
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) {
            el.scrollIntoView({ block: 'center', inline: 'nearest' });
            let parent = el.parentElement;
            while (parent) {
              if (parent.classList.contains('filtro') || parent.id.includes('filtro') || parent.scrollHeight > parent.clientHeight) {
                const offset = el.getBoundingClientRect().top - parent.getBoundingClientRect().top;
                parent.scrollTop += offset - (parent.clientHeight / 2);
                break;
              }
              parent = parent.parentElement;
            }
          }
        }, selector);
        
        await page.waitForTimeout(800);
        await locator.scrollIntoViewIfNeeded();
        await locator.waitFor({ state: 'visible', timeout: 5000 });

        // Focus and clear thoroughly to prevent "jeitado" or "Autorizadoejeitado"
        await locator.focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Backspace');
        // Extra insurance: clear via JS
        await locator.evaluate((el: HTMLInputElement) => { el.value = ''; });
        await locator.fill(''); 
        
        await page.waitForTimeout(300); // Wait a bit after clearing
        
        // For the status dropdown/combobox, we might need a different approach
        if (label === 'Status') {
          await locator.type(value, { delay: 200 });
          await page.waitForTimeout(1000);
          // We will handle Tab/Enter in the main sequence for Status
        } else if (label.toLowerCase().includes('data') || label.toLowerCase().includes('date')) {
          // For dates, typing is often better than filling if there's a mask or auto-reset
          await locator.type(value, { delay: 100 });
          await page.waitForTimeout(500);
        } else {
          // Use fill for speed and reliability, then type a space and backspace to trigger events if needed
          await locator.fill(value);
          await page.keyboard.press('End');
          await page.keyboard.type(' ');
          await page.keyboard.press('Backspace');
        }
        
        if (label !== 'Status') {
          await page.keyboard.press('Tab');
        }
        logger.log(`Filled ${label}: ${value}`, 'info');
      } catch (e: any) {
        logger.log(`Failed to fill ${label}: ${e.message}.`, 'warning');
      }
    };

    // Forced Field Interaction as per user request
    const forcedFill = async (selector: string, value: string, label: string) => {
      if (!value) return;
      const locator = page.locator(selector).first();
      try {
        await locator.waitFor({ state: 'attached', timeout: 15000 });
        await locator.scrollIntoViewIfNeeded();
        await locator.focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Backspace');
        await locator.evaluate((el: HTMLInputElement) => { el.value = ''; });
        await locator.type(value, { delay: 100 });
        await page.keyboard.press('Tab');
        logger.log(`Forced Filled ${label}: ${value}`, 'info');
      } catch (e: any) {
        logger.log(`Failed forced fill for ${label}: ${e.message}`, 'warning');
      }
    };

    // Optimized Sequence: Job -> Status -> Dates -> Series -> Note
    
    // Step 1: Job Field (Formatted)
    if (data.job) {
      const jobNum = data.job.trim();
      if (jobNum) {
        // Format: RLJ<job>-RFM_400 (NFe) with 4 digit padding
        const paddedJob = jobNum.padStart(4, '0');
        const formattedJob = `RLJ-${paddedJob}-RFM_400 (NFe)`;
        logger.log(`Formatting Job: ${jobNum} -> ${formattedJob}`, 'info');
        // Use exact matches for "Job" to avoid "TipoDeJob"
        // Added #JobId-input based on user provided HTML
        const jobSelector = '#JobId-input, input[name="JobId-input"], input[name="Job"], #Job, input[id="Job"], [placeholder="Job"]';
        await scrollAndFill(jobSelector, formattedJob, 'Job');
        await page.waitForTimeout(1000); // Wait after Job
      }
    }

    // Step 2: Status
    const statusToFill = data.status || 'Rejeitado';
    // Use a more direct approach for Status to ensure it writes
    const statusSelector = '#StatusId-input, [name="StatusId"], #Status, input[aria-owns="StatusId_listbox"], #Status-input';
    
    logger.log(`Setting Status to: ${statusToFill}`, 'info');
    await scrollAndFill(statusSelector, statusToFill, 'Status');
    
    // Ensure focus is correct before tabbing
    await page.locator(statusSelector).first().focus();
    await page.waitForTimeout(500);
    
    // User requested: write status, 3 tab and enter
    await page.keyboard.press('Tab');
    await page.waitForTimeout(200);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(200);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
    logger.log(`Tab 3x and Enter pressed after status: ${statusToFill}`, 'info');
    await page.waitForTimeout(1000); // Wait 1s after sequence

    // Step 3: Dates
    const now = new Date();
    const startDate = new Date();
    startDate.setDate(now.getDate() - daysBack);

    const formatDate = (date: Date) => {
      const d = String(date.getDate()).padStart(2, '0');
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const y = date.getFullYear();
      return `${d}/${m}/${y}`;
    };

    const startStr = formatDate(startDate);
    const endStr = formatDate(now);

    logger.log(`Setting date range: ${startStr} to ${endStr}`, 'info');
    
    // Data Inicial
    await scrollAndFill('input[name="StartDate"], #StartDate, [placeholder*="Início"], [placeholder*="Inicial"], [placeholder*="inicial"], [placeholder*="start"]', startStr, 'Data Inicial');
    await page.waitForTimeout(1000); // Wait 1s after StartDate

    // Data Final
    await scrollAndFill('input[name="EndDate"], #EndDate, [placeholder*="Fim"], [placeholder*="Final"]', endStr, 'Data Final');
    await page.waitForTimeout(1000); // Wait 1s after EndDate

    // Step 4: N Documento and Series
    if (data.series_no) {
      await forcedFill('input[name*="Serie"], input[name*="Series"], #Serie, #Series, #NrSerie, [placeholder*="Série"], [placeholder*="Serie"]', data.series_no, 'Series');
    }
    if (data.fiscal_doc_no) {
      await forcedFill('input[name*="Documento"], input[name*="DocumentNumber"], #DocumentNumber, #NrDocumento, [placeholder*="Documento"]', data.fiscal_doc_no, 'Doc Number');
    }

    // Step 4: Skip DocKey as per user request ("dont use any more field after doc no and series")
    logger.log('Skipping DocKey field as requested.', 'info');

    // Stabilization before search
    await page.waitForTimeout(1000);

    // Intelligent Scrolling for "Pesquisar"
    logger.log('Scrolling to search button...', 'info');
    await page.evaluate(() => {
      const container = document.querySelector('.div-page-filter, .filtro, #filtro, [class*="filtro"], [id*="filtro"]');
      if (container) {
        container.scrollTop = container.scrollHeight; 
      }
    });
    await page.mouse.wheel(0, 1000);
    await page.waitForTimeout(1000);

    // Click Pesquisar/Filtrar
    const searchBtnSelector = [
      '#buttonSubmit', // Priority 1 as per user provided HTML
      'div.div-ui-button#buttonSubmit',
      'button:has-text("Pesquisar")',
      'input[type="submit"][value*="Pesquisar"]',
      'button:has-text("Filtrar")',
      'input[type="submit"][value*="Filtrar"]',
      '#FilterButton',
      'button:has-text("Consultar")',
      'button:has-text("Buscar")',
      'button:has-text("Search")',
      'button[type="submit"]',
      'input[type="submit"]',
      '.btn-search',
      '.btn-primary',
      'xpath=//button[contains(text(), "Pesquisa")]',
      'xpath=//input[contains(@value, "Pesquisa")]',
      'button:visible'
    ].join(', ');

    const searchBtn = page.locator(searchBtnSelector).first();
    
    try {
      logger.log('Waiting for search button to be visible...', 'info');
      await searchBtn.waitFor({ state: 'visible', timeout: 15000 });
      await searchBtn.scrollIntoViewIfNeeded();
      
      await page.waitForTimeout(1000);
      
      logger.log('Clicking search button...', 'info');
      // Try regular click first, then force click if it fails
      try {
        await searchBtn.click({ delay: 150, timeout: 5000 });
      } catch (e) {
        await searchBtn.click({ delay: 150, force: true });
      }
      logger.log('Search button clicked successfully.', 'success');
    } catch (e) {
      logger.log('Standard search button click failed, trying alternative methods...', 'warning');
      await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button, input[type="submit"], div.div-ui-button'));
        const searchBtn = btns.find(b => {
          const text = (b.textContent || (b as HTMLInputElement).value || '').toLowerCase();
          return (text.includes('pesquisar') || text.includes('filtrar') || text.includes('consultar')) && !text.includes('limpar');
        });
        if (searchBtn) (searchBtn as HTMLElement).click();
      });
    }
    
    // Wait for results
    logger.log('Waiting 5 seconds for results...', 'info');
    await page.waitForTimeout(5000);
    await page.waitForLoadState('networkidle').catch(() => {});
    logger.log('Search finished.', 'success');
    // User requested: div.t-grid-content table tbody tr
    const gridRowSelector = 'div.t-grid-content table tbody tr';
    const noResultsSelector = '.no-results-message, :has-text("Nenhum registro encontrado"), :has-text("Não foram encontrados registros")';
    
    try {
      await page.waitForSelector(gridRowSelector, { state: 'visible', timeout: 20000 });
      logger.log('Grid rows detected.', 'success');
    } catch (e) {
      // Check if "No results" is visible
      if (await page.locator(noResultsSelector).isVisible()) {
        logger.log('No results found for the given criteria.', 'warning');
        throw new Error('No results found for the given criteria.');
      }
      logger.log('Grid update timeout. Checking for any table rows as fallback...', 'warning');
      await page.waitForSelector('table tbody tr', { state: 'attached', timeout: 5000 }).catch(() => {});
    }
    
    await AuthManager.capture(page, 'Filtering Results Complete');

    // 3. Extraction
    const gridRows = page.locator(gridRowSelector);
    const rowCount = await gridRows.count();
    
    if (rowCount === 0) {
      logger.log('No rows found in grid after search.', 'warning');
      return { accessKey: 'N/A', status: 'No Results' };
    }

    const row = gridRows.first();
    await AuthManager.capture(page, 'Results Loaded');
    
    // Extract all fields from the grid row before opening modal
    const gridRowData = await row.locator('td').evaluateAll(tds => 
      tds.map(td => (td as HTMLElement).innerText.trim())
    ).catch(() => []);
    logger.log(`Extracted ${gridRowData.length} fields from grid row.`, 'info');

    // Use more flexible text extraction for the row
    let accessKey = 'N/A';
    let status = 'N/A';

    try {
      accessKey = await row.locator('td').nth(2).innerText({ timeout: 5000 });
    } catch (e) {
      logger.log('Primary extraction failed, trying .chave-acesso-cell', 'warning');
      accessKey = await page.locator('.chave-acesso-cell').first().innerText({ timeout: 3000 }).catch(() => 'N/A');
    }

    try {
      status = await row.locator('td').nth(5).innerText({ timeout: 5000 });
    } catch (e) {
      logger.log('Primary status extraction failed, trying .status-cell', 'warning');
      status = await page.locator('.status-cell').first().innerText({ timeout: 3000 }).catch(() => 'N/A');
    }

    logger.log(`Found Access Key: ${accessKey} | Status: ${status}`, 'success');

    // --- NEW: Deep Extraction from Modal ---
    let modalData: any = {
      document_number: 'N/A',
      job_name: 'N/A',
      full_access_key: 'N/A',
      history: []
    };

    try {
      logger.log('Opening document details modal...', 'info');
      await row.dblclick({ timeout: 5000 });
      
      const modalSelector = '.documentDetail';
      await page.waitForSelector(modalSelector, { state: 'visible', timeout: 15000 });
      logger.log('Document details modal visible.', 'success');
      
      // 1. Extract Header Info
      const titleLines = await page.locator('.divTitleText').evaluate(el => 
        (el as HTMLElement).innerText.split('\n').map(s => s.trim()).filter(Boolean)
      ).catch(() => []);

      if (titleLines.length >= 3) {
        const clean = (val: string) => {
          return val
            .replace(/\(NFe\)/gi, '')
            .replace(/NFe/gi, '')
            .replace(/N documento/gi, '')
            .replace(/series/gi, '')
            .replace(/Histórico/gi, '')
            .replace(/Normal/gi, '')
            .trim();
        };

        modalData.document_number = clean(titleLines[0]);
        modalData.job_name = clean(titleLines[1]);
        modalData.full_access_key = clean(titleLines[2]);
        // Series might be in the grid row data (column 2 based on user HTML)
        modalData.series = gridRowData.length > 1 ? gridRowData[1] : 'N/A';
        
        logger.log(`Extracted Modal Header - Doc: ${modalData.document_number}, Job: ${modalData.job_name}`, 'info');
      }

      // 2. Extract History Table
      logger.log('Extracting history table...', 'info');
      const historyRows = page.locator('.div-Quebra table tbody tr');
      const histCount = await historyRows.count();
      
      for (let i = 0; i < histCount; i++) {
        const hRow = historyRows.nth(i);
        const cells = hRow.locator('td');
        const cellCount = await cells.count();
        
        if (cellCount >= 4) {
          modalData.history.push({
            message: await cells.nth(0).innerText().catch(() => ''),
            code: await cells.nth(1).innerText().catch(() => ''),
            date: await cells.nth(2).innerText().catch(() => ''),
            status: await cells.nth(3).innerText().catch(() => '')
          });
        }
      }
      logger.log(`Extracted ${modalData.history.length} history entries.`, 'success');

      // Close modal
      await page.keyboard.press('Escape');
      await page.waitForSelector(modalSelector, { state: 'hidden', timeout: 5000 }).catch(() => {});

    } catch (e: any) {
      logger.log(`Modal extraction failed or timed out: ${e.message}`, 'warning');
      modalData.error = e.message;
    }

    // 4. Finalize and Save JSON
    const endTime = Date.now();
    const executionTimeMs = endTime - startTime;

    const finalResult = {
      header: {
        doc_number: modalData.document_number,
        job_name: modalData.job_name,
        access_key: modalData.full_access_key,
        series: modalData.series,
        status_text: status,
        grid_row_all_fields: gridRowData
      },
      history: modalData.history,
      metadata: {
        process_time: `${(executionTimeMs / 1000).toFixed(2)}s`,
        execution_time: `${(executionTimeMs / 1000).toFixed(2)}s`,
        days_back_used: daysBack,
        timestamp: new Date().toISOString()
      }
    };

    try {
      const filePath = path.join(process.cwd(), 'extracted_note_data.json');
      fs.writeFileSync(filePath, JSON.stringify(finalResult, null, 2));
      logger.log(`Data saved to extracted_note_data.json`, 'success');
    } catch (e: any) {
      logger.log(`Failed to save JSON file: ${e.message}`, 'error');
    }

    logger.log('Search and extraction complete. Waiting 10 seconds for final validation...', 'success');
    await AuthManager.capture(page, 'Final State - Task Finished');
    await page.waitForTimeout(10000); // Keep browser open for 10s for user to see
    return finalResult;
  }
}

/**
 * RPAWorker orchestrates the browser and strategies
 */
class RPAWorker {
  private browser: Browser | null = null;
  private currentContext: BrowserContext | null = null;

  async stop() {
    if (this.currentContext) {
      await this.currentContext.close().catch(() => {});
      this.currentContext = null;
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
    logger.setBusy(false);
    logger.log('Worker stopped manually.', 'warning');
  }

  async run(strategy: RPAStrategy, data: any, callbackUrl: string, headless: boolean = true) {
    this.currentContext = null;
    logger.setBusy(true);
    try {
      // Delete existing page structure dump at start of task
      const structurePath = path.join(process.cwd(), 'page_structure.json');
      if (fs.existsSync(structurePath)) {
        fs.unlinkSync(structurePath);
        logger.log('Cleared old page structure dump.', 'info');
      }

      this.browser = await chromium.launch({
        args: ['--start-maximized'],
        proxy: { server: `http://${process.env.PROXY_HOST}:${process.env.PROXY_PORT}` },
        headless: headless
      });

      const hasSession = fs.existsSync(STORAGE_STATE_PATH);
      this.currentContext = await this.browser.newContext({
        storageState: hasSession ? STORAGE_STATE_PATH : undefined,
        viewport: null // Use null with --start-maximized to let browser handle sizing
      });

      const page = await this.currentContext.newPage();

      // Verify session or login
      logger.log('Verifying session...', 'info');
      await page.goto('http://nfecd-gpa.unisys.com.br/eFormseMonitor/', { waitUntil: 'domcontentloaded' });
      
      // Wait for potential redirects and check for dashboard elements
      await page.waitForTimeout(5000);
      const dashboardSelectors = 'a:has-text("Pesquis"), .menu-item-pesquisa, .fa-search, .logout-button, a:has-text("Sair")';
      const dashboardDetected = await page.locator(dashboardSelectors).isVisible().catch(() => false);
      const isLoginPage = page.url().includes('login') || await page.locator('input[name="UserName"], #UserName').isVisible().catch(() => false);

      if (!dashboardDetected || isLoginPage || !hasSession) {
        logger.log('Session expired, missing, or login page detected. Re-authenticating...', 'warning');
        await AuthManager.login(page);
      } else {
        logger.log('Session valid. Dashboard detected.', 'success');
      }

      const result = await strategy.execute(page, data);
      
      if (callbackUrl && callbackUrl.startsWith('http')) {
        logger.log(`Posting results to callback: ${callbackUrl}`, 'info');
        try {
          await axios.post(callbackUrl, {
            ...data,
            ...result,
            success: true,
            timestamp: new Date().toISOString()
          });
          logger.log('Callback successful.', 'success');
        } catch (e: any) {
          logger.log(`Callback failed for URL [${callbackUrl}]: ${e.message}`, 'error');
        }
      }
      return result;

    } catch (error: any) {
      logger.log(`Worker Error: ${error.message}`, 'error');
      if (callbackUrl && callbackUrl.startsWith('http')) {
        await axios.post(callbackUrl, {
          ...data,
          success: false,
          error: error.message,
          timestamp: new Date().toISOString()
        }).catch(e => logger.log(`Callback failed: ${e.message}`, 'error'));
      }
      throw error;
    } finally {
      if (this.currentContext) await this.currentContext.close().catch(() => {});
      if (this.browser) await this.browser.close().catch(() => {});
      this.currentContext = null;
      logger.setBusy(false);
    }
  }
}

const worker = new RPAWorker();

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/logs', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    logger.addClient(Date.now(), res);
    req.on('close', () => logger.removeClient(Date.now()));
  });

  app.get('/api/screenshot', (req, res) => {
    if (!latestScreenshot) {
      return res.status(404).send('No screenshot available');
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.send(latestScreenshot);
  });

  app.post('/process-note', async (req, res) => {
    const { 
      note_fiscal, 
      callback_url,
      days_back,
      fiscal_doc_no,
      series_no,
      status,
      job,
      headless,
      debug
    } = req.body;
    
    // Set 300s timeout for the request to prevent 408
    req.setTimeout(300000);

    if (days_back === undefined || days_back === null || days_back === '') {
      return res.status(400).json({ error: 'Missing required field: days_back' });
    }

    const daysBackInt = parseInt(String(days_back));
    if (isNaN(daysBackInt)) {
      return res.status(400).json({ error: 'days_back must be a valid number' });
    }

    logger.log('API Request received. Processing synchronously...', 'info');
    
    try {
      const result = await worker.run(new DoubleAbortStrategy(), { 
        note_fiscal: note_fiscal || '', 
        days_back: daysBackInt, 
        fiscal_doc_no, 
        series_no,
        status: status || 'Rejeitado',
        job,
        debug: !!debug
      }, callback_url, headless !== false);
      
      res.json(result);
    } catch (error: any) {
      res.status(500).json({ 
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });

  app.post('/stop-worker', (req, res) => {
    worker.stop();
    res.json({ status: 'stopping', message: 'Worker stop signal sent' });
  });

  // Vite middleware
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => res.sendFile(path.join(distPath, 'index.html')));
  }

  const server = app.listen(3000, '0.0.0.0', () => {
    console.log('Server running on http://localhost:3000');
  });
  
  // Set global server timeout to 5 minutes
  server.timeout = 300000;
}

startServer();
