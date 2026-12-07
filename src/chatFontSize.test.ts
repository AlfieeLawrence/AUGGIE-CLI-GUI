import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  clampChatFontSize,
  formatChatFontSizeCss,
  nudgeChatFontSize,
} from './chatFontSize';

test('clampChatFontSize clamps to 10–18 and defaults invalid input', () => {
  assert.equal(clampChatFontSize(12.5), 12.5);
  assert.equal(clampChatFontSize(9), CHAT_FONT_SIZE_MIN);
  assert.equal(clampChatFontSize(18.4), CHAT_FONT_SIZE_MAX);
  assert.equal(clampChatFontSize('11'), 11);
  assert.equal(clampChatFontSize(undefined), CHAT_FONT_SIZE_DEFAULT);
  assert.equal(clampChatFontSize('nope'), CHAT_FONT_SIZE_DEFAULT);
});

test('formatChatFontSizeCss emits px and nudge steps by 0.5', () => {
  assert.equal(formatChatFontSizeCss(12.5), '12.5px');
  assert.equal(nudgeChatFontSize(12.5, 0.5), 13);
  assert.equal(nudgeChatFontSize(10, -1), 10);
  assert.equal(nudgeChatFontSize(18, 1), 18);
  assert.equal(formatChatFontSizeCss(nudgeChatFontSize(17.8, 1)), '18px');
});
