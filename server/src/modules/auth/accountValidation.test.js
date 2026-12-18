import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateProfileUpdate,
  validateChangePassword,
  validateAccountDeletion,
} from './accountValidation.js';

describe('validateProfileUpdate', () => {
  it('trims valid fullName and accepts 1-100 characters', () => {
    const result = validateProfileUpdate({ fullName: '  Alex Mercer  ' });
    assert.equal(result.ok, true);
    assert.equal(result.data.fullName, 'Alex Mercer');
  });

  it('rejects empty or whitespace-only fullName', () => {
    const result = validateProfileUpdate({ fullName: '   ' });
    assert.equal(result.ok, false);
    assert.equal(result.details[0].field, 'fullName');
  });

  it('rejects fullName exceeding 100 characters', () => {
    const result = validateProfileUpdate({ fullName: 'a'.repeat(101) });
    assert.equal(result.ok, false);
    assert.match(result.details[0].message, /100/);
  });
});

describe('validateChangePassword', () => {
  it('accepts valid currentPassword and 8+ character newPassword', () => {
    const result = validateChangePassword({
      currentPassword: 'OldPassword1!',
      newPassword: 'NewPassword2@',
    });
    assert.equal(result.ok, true);
    assert.equal(result.data.newPassword, 'NewPassword2@');
  });

  it('rejects missing currentPassword or short newPassword', () => {
    const missingCurrent = validateChangePassword({
      currentPassword: '',
      newPassword: 'NewPassword2@',
    });
    assert.equal(missingCurrent.ok, false);

    const shortNew = validateChangePassword({
      currentPassword: 'OldPassword1!',
      newPassword: 'short',
    });
    assert.equal(shortNew.ok, false);
    assert.equal(shortNew.details[0].field, 'newPassword');
  });
});

describe('validateAccountDeletion', () => {
  it('requires non-empty password or confirmation text', () => {
    assert.equal(validateAccountDeletion({ password: '' }).ok, false);
    assert.equal(validateAccountDeletion({ confirmation: '' }).ok, false);
    assert.equal(validateAccountDeletion({ password: 'MyPassword1!' }).ok, true);
    assert.equal(validateAccountDeletion({ confirmation: 'DELETE' }).ok, true);
  });
});
