import { describe, expect, it } from 'vitest';
import {
  __resetShareTokensForTest,
  isShareView,
  rememberReviewShareToken,
  reviewIdFromPath,
  reviewIdFromUrl,
  reviewShareToken,
  shareTokenForRequest,
} from './share-token';

describe('reviewIdFromPath / reviewIdFromUrl', () => {
  it('只识别评审详情路径与评审子资源 URL', () => {
    expect(reviewIdFromPath('/reviews/125')).toBe(125);
    expect(reviewIdFromPath('/reviews/125/')).toBe(125);
    expect(reviewIdFromPath('/reviews')).toBeNull();
    expect(reviewIdFromPath('/projects/3')).toBeNull();

    expect(reviewIdFromUrl('/reviews/125')).toBe(125);
    expect(reviewIdFromUrl('/reviews/125/comments')).toBe(125);
    expect(reviewIdFromUrl('/reviews/125/file-diff?path=a.c')).toBe(125);
    expect(reviewIdFromUrl('/reviews?projectId=3')).toBeNull();
    expect(reviewIdFromUrl('/projects/3/commits/9/impact')).toBeNull();
  });
});

describe('token 存取与请求匹配', () => {
  it('按 reviewId 分键存储；不同评审互不覆盖', () => {
    __resetShareTokensForTest();
    rememberReviewShareToken(125, 'kbr_a');
    rememberReviewShareToken(126, 'kbr_b');

    expect(reviewShareToken(125)).toBe('kbr_a');
    expect(reviewShareToken(126)).toBe('kbr_b');
    expect(reviewShareToken(127)).toBeNull();
  });

  it('axios 请求按 URL 里的评审 id 取 token；列表/项目接口不带', () => {
    __resetShareTokensForTest();
    rememberReviewShareToken(125, 'kbr_a');

    expect(shareTokenForRequest('/reviews/125')).toBe('kbr_a');
    expect(shareTokenForRequest('/reviews/125/comments')).toBe('kbr_a');
    expect(shareTokenForRequest('/reviews/125/files')).toBe('kbr_a');
    expect(shareTokenForRequest('/reviews/125/file-diff?path=a.c')).toBe('kbr_a');
    expect(shareTokenForRequest('/reviews/126')).toBeNull();
    expect(shareTokenForRequest('/reviews')).toBeNull();
    expect(shareTokenForRequest('/auth/me')).toBeNull();
  });

  it('isShareView 只看有 token 的评审详情页', () => {
    __resetShareTokensForTest();
    rememberReviewShareToken(125, 'kbr_a');

    expect(isShareView('/reviews/125')).toBe(true);
    expect(isShareView('/reviews/126')).toBe(false);
    expect(isShareView('/reviews')).toBe(false);
  });

  it('非法 reviewId / 空 token 不写入', () => {
    __resetShareTokensForTest();
    rememberReviewShareToken(0, 'kbr_a');
    rememberReviewShareToken(125, '');

    expect(reviewShareToken(0)).toBeNull();
    expect(reviewShareToken(125)).toBeNull();
  });
});
