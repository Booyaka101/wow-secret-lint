export function errorCode(err) {
    return typeof err === 'object' && err !== null && 'code' in err
        ? String(err.code)
        : undefined;
}
export function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
}
