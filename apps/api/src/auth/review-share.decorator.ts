import { SetMetadata } from '@nestjs/common';

/**
 * 评审分享只读访问（review-share-token）。
 *
 * 标在**只读 GET** 上；`SessionsGuard` 见到该元数据时先尝试请求头里的分享 token，
 * 命中则挂 `req.reviewGuest` 放行，路径 id 必须与 token 绑定评审一致。
 * 写接口、列表、项目/浏览等一律不标——分享 token 对它们无效。
 */
export const REVIEW_SHARE_KEY = 'reviewShareAccess';
export const ReviewShareAccess = () => SetMetadata(REVIEW_SHARE_KEY, true);

/** 分享 token 的请求头名；前端只在 `/reviews/<id>` 系请求上携带 */
export const REVIEW_SHARE_HEADER = 'x-review-share-token';

/** 分享访客身份：只有「能读哪一条评审」这一项，没有用户、角色或写权限 */
export interface ReviewShareGuest {
  reviewId: number;
}
