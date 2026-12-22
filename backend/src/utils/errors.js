export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export const badRequest = (message = 'Bad request') => new ApiError(400, message);
export const unauthorized = (message = 'Unauthorized') => new ApiError(401, message);
export const forbidden = (message = 'Forbidden') => new ApiError(403, message);
export const conflict = (message = 'Conflict') => new ApiError(409, message);

// Identical 404s for "does not exist" and "exists but you are not a member",
// so the API never leaks which resource IDs are real.
export const groupNotFound = () => new ApiError(404, 'Group not found');
export const expenseNotFound = () => new ApiError(404, 'Expense not found');
export const settlementNotFound = () => new ApiError(404, 'Settlement not found');
export const memberNotFound = () => new ApiError(404, 'Member not found');
