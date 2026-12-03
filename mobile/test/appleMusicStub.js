// Native module; tests that care mock it themselves.
module.exports = { Auth: { authorize: async () => ({ status: 'denied' }), checkSubscription: async () => ({ canPlayCatalogContent: false }) }, AuthStatus: { AUTHORIZED: 'authorized' } };
