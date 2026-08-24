import { bootConfig, siteFormats } from '../boot';

function prime( overrides: Record< string, unknown > = {} ): void {
  ( window as { reservantAdmin?: unknown } ).reservantAdmin = {
    restRoot: '/wp-json/', nonce: 'n', caps: ['reservant_manage_bookings'],
    currency: 'EUR', timezone: 'Europe/Athens', granularityMin: 5, startOfWeek: 1,
    dateFormat: 'F j, Y', timeFormat: 'g:i a',
    ...overrides,
  };
}

describe('bootConfig', () => {
  it('throws without injected config', () => {
    delete (window as { reservantAdmin?: unknown }).reservantAdmin;
    expect(() => bootConfig()).toThrow('reservantAdmin missing');
  });
  it('returns the injected config', () => {
    prime();
    expect(bootConfig().currency).toBe('EUR');
    expect(bootConfig().startOfWeek).toBe(1);
    expect(bootConfig().dateFormat).toBe('F j, Y');
    expect(bootConfig().timeFormat).toBe('g:i a');
  });
});

describe('siteFormats', () => {
  // Two different stored values per option, because one value cannot tell "converts the option"
  // apart from "hardcodes the pattern that happens to match".
  it.each([
    ['F j, Y', 'g:i a', 'MMMM d, yyyy', 'h:mm aaa'],
    ['d/m/Y', 'H:i', 'dd/MM/yyyy', 'HH:mm'],
  ])('converts the raw PHP formats %s / %s to date-fns patterns', (dateFormat, timeFormat, date, time) => {
    prime({ dateFormat, timeFormat });
    expect(siteFormats()).toEqual({ date, time, dateTime: `${date} ${time}` });
  });

  it('degrades a bootstrap that predates the fields to the shipped WordPress defaults', () => {
    // An inline config cached from an older plugin build carries no dateFormat/timeFormat at
    // all. `convertPhpFormat(undefined)` would throw - the blanked-SPA failure the converter
    // exists to prevent - so the accessor substitutes the same shipped defaults
    // `AdminPage::displayFormat()` uses for a blanked option.
    prime({ dateFormat: undefined, timeFormat: undefined });
    expect(siteFormats()).toEqual({
      date: 'MMMM d, yyyy',
      time: 'h:mm aaa',
      dateTime: 'MMMM d, yyyy h:mm aaa',
    });
  });
});
