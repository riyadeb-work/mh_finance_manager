/**
 * Default seed data for a fresh Unspent installation.
 * Mirrors v1 default categories and includes a default Cash account.
 */

export const DEFAULT_ACCOUNT_ID = 'acc-cash';

export const SEED_TIMESTAMP = '1970-01-01T00:00:00.000Z';

export const SYNCED_SETTINGS_FIELDS = Object.freeze([
  'currency',
  'locale',
  'cycleStartDay',
  'warnPct',
  'paceTolerancePct',
  'defaultAccountId',
  'monthlyCycleLimit',
]);

export const DEFAULT_SETTINGS = Object.freeze({
  id: 'main',
  currency: 'INR',
  locale: 'en-IN',
  cycleStartDay: 1,
  warnPct: 80,
  paceTolerancePct: 10,
  defaultAccountId: DEFAULT_ACCOUNT_ID,
  monthlyCycleLimit: 0,
});

export const DEFAULT_ACCOUNTS = Object.freeze([
  Object.freeze({
    id: DEFAULT_ACCOUNT_ID,
    name: 'Cash',
    type: 'Cash',
    openingBalance: 0,
    color: '#2e7d32',
    creditLimit: 0,
    statementDay: null,
    dueDay: null,
    archived: false,
  }),
]);

export const DEFAULT_CATEGORIES = Object.freeze([
  // Expense — Needs
  { id: 'cat-food', name: 'Food & Dining', type: 'expense', group: 'needs', icon: 'restaurant', color: '#e65100', archived: false },
  { id: 'cat-groceries', name: 'Groceries', type: 'expense', group: 'needs', icon: 'shopping_cart', color: '#2e7d32', archived: false },
  { id: 'cat-transport', name: 'Transport', type: 'expense', group: 'needs', icon: 'directions_car', color: '#1565c0', archived: false },
  { id: 'cat-bills', name: 'Bills & Utilities', type: 'expense', group: 'needs', icon: 'receipt_long', color: '#00838f', archived: false },
  { id: 'cat-rent', name: 'Rent & Housing', type: 'expense', group: 'needs', icon: 'home', color: '#4527a0', archived: false },
  { id: 'cat-health', name: 'Health & Medical', type: 'expense', group: 'needs', icon: 'medical_services', color: '#c62828', archived: false },
  { id: 'cat-education', name: 'Education', type: 'expense', group: 'needs', icon: 'school', color: '#283593', archived: false },

  // Expense — Wants
  { id: 'cat-shopping', name: 'Shopping', type: 'expense', group: 'wants', icon: 'shopping_bag', color: '#ad1457', archived: false },
  { id: 'cat-entertainment', name: 'Entertainment', type: 'expense', group: 'wants', icon: 'movie', color: '#6a1b9a', archived: false },
  { id: 'cat-travel', name: 'Travel', type: 'expense', group: 'wants', icon: 'flight', color: '#0277bd', archived: false },
  { id: 'cat-subscriptions', name: 'Subscriptions', type: 'expense', group: 'wants', icon: 'subscriptions', color: '#558b2f', archived: false },
  { id: 'cat-personal', name: 'Personal Care', type: 'expense', group: 'wants', icon: 'spa', color: '#ef6c00', archived: false },
  { id: 'cat-gifts', name: 'Gifts & Donations', type: 'expense', group: 'wants', icon: 'redeem', color: '#d81b60', archived: false },
  { id: 'cat-other-exp', name: 'Other Expense', type: 'expense', group: 'wants', icon: 'more_horiz', color: '#546e7a', archived: false },

  // Expense — Savings
  { id: 'cat-investments', name: 'Investments', type: 'expense', group: 'savings', icon: 'trending_up', color: '#1b5e20', archived: false },
  { id: 'cat-emergency', name: 'Emergency Fund', type: 'expense', group: 'savings', icon: 'savings', color: '#00695c', archived: false },

  // Income
  { id: 'cat-salary', name: 'Salary', type: 'income', group: 'income', icon: 'payments', color: '#2e7d32', archived: false },
  { id: 'cat-freelance', name: 'Freelance & Business', type: 'income', group: 'income', icon: 'work', color: '#1565c0', archived: false },
  { id: 'cat-interest', name: 'Interest & Dividends', type: 'income', group: 'income', icon: 'account_balance', color: '#00838f', archived: false },
  { id: 'cat-bonus', name: 'Gift & Bonus', type: 'income', group: 'income', icon: 'card_giftcard', color: '#6a1b9a', archived: false },
  { id: 'cat-other-inc', name: 'Other Income', type: 'income', group: 'income', icon: 'add_card', color: '#546e7a', archived: false },
]);
