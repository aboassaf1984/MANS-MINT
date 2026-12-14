// Shared session state for views.
export const state = { me: null, lookups: null, settings: null };
export const can = (perm) => !!state.me?.permissions?.[perm];
export const lookup = (list, id, key = 'id') => state.lookups?.[list]?.find((x) => String(x[key]) === String(id));
