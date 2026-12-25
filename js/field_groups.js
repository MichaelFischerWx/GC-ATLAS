// GC-ATLAS — how the field picker is organised.
//
// By topic, in the order a general-circulation course meets them: the mean
// state, the mean meridional circulation, the energy and angular-momentum
// budgets, the eddies and what they carry, the jets and storm tracks, the
// planetary waves, the tropics. Each topic lists its maps and, in the main
// picker, the section-panel diagnostics that go with it (`xs:` entries), so
// that Ψ, EP flux and the budgets are found where one looks for them.

/** Diagnostics of the section panel (and the Lorenz cycle) as picker
 *  entries: the state each one opens. */
export const PANELS = {
    'xs:ug':        { name: 'Geostrophic wind section', open: { field: 'u', level: 200, xsDiag: 'ug' },
        hint: 'Zonal-mean wind computed from the height field, to compare with the real wind: thermal-wind balance.', aka: 'thermal wind geostrophic balance' },
    'xs:N2':        { name: 'Static stability section (N²)', open: { field: 't', level: 500, xsDiag: 'N2' },
        hint: 'N² jumps at the tropopause.', aka: 'brunt vaisala stability stratification N2 lapse rate' },
    'xs:psi':       { name: 'Mass streamfunction (Ψ)', open: { field: 'v', level: 200, xsDiag: 'psi' },
        hint: 'The Hadley, Ferrel and polar cells. Ψ > 0 turns clockwise with north on the right: the northern Hadley cell.', aka: 'ψ psi MMC hadley cell ferrel cell polar cell overturning meridional streamfunction' },
    'xs:transport': { name: 'Meridional energy transport (PW)', open: { field: 'netrad', annual: true, xsDiag: 'transport', trAvg: 'annual' },
        hint: 'Northward transport across each latitude, against what the radiation requires.', aka: 'poleward heat transport petawatts required transport carriers' },
    'xs:hbudget':   { name: 'Energy budget section (MSE)', open: { field: 'mse', level: 850, xsDiag: 'hbudget' },
        hint: 'Moist static energy budget: what the mean circulation and the stationary eddies converge.', aka: 'MSE budget heating' },
    'xs:M':         { name: 'Angular momentum section (M)', open: { field: 'u', level: 200, xsDiag: 'M' },
        hint: 'M per unit mass. The upper branch of the Hadley cell would follow its contours if it conserved M.', aka: 'absolute angular momentum hide held hou conservation' },
    'xs:mbudget':   { name: 'Angular momentum budget', open: { field: 'u', level: 200, xsDiag: 'mbudget' },
        hint: 'Flux convergences and the friction and mountain torques by latitude.', aka: 'torque friction mountain torque M budget momentum budget' },
    'xs:epflux':    { name: 'EP flux', open: { field: 'u', level: 250, xsDiag: 'epflux' },
        hint: 'Arrows: momentum flux sideways, heat flux upward. Shading: divergence, the push on the mean wind.', aka: 'eliassen palm EP flux wave activity divergence transient stationary eddies' },
    'xs:lorenz':    { name: 'Lorenz energy cycle', open: { field: 't', level: 850, showLorenz: true },
        hint: 'Reservoirs of available potential and kinetic energy, and the conversions between them.', aka: 'APE available potential energy kinetic energy conversion PM PE KM KE four boxes' },
    'xs:qbudget':   { name: 'Moisture budget section', open: { field: 'q', level: 850, xsDiag: 'qbudget' },
        hint: 'What the mean circulation and the stationary eddies do to the zonal-mean humidity.', aka: 'water vapour budget q budget' },
};

/** [topic, entries], in reading order. Search also matches the topic, and
 *  `aka` adds words that belong to every entry of it. */
export const FIELD_GROUPS = [
    ['Mean state', ['u', 'wspd', 't', 'theta', 'z', 'msl', 't2m', 'sst', 'xs:ug', 'xs:N2'], 'zonal mean climatology thermal wind'],
    ['Moisture and moist static energy', ['q', 'r', 'tcwv', 'mse', 'thetae', 'd2m', 'blh'], ''],
    ['Mean meridional circulation', ['xs:psi', 'v', 'w', 'viman', 'vimae'], 'hadley ferrel cell overturning'],
    ['Radiation and energy balance', ['netrad', 'tsr', 'olr', 'tisr', 'albedo', 'swcre', 'lwcre', 'netcre', 'sfcnet', 'ssr', 'str', 'sshf', 'slhf'], 'heating'],
    ['Poleward energy transport', ['xs:transport', 'xs:hbudget', 'vitoen', 'vithen', 'vign', 'viken', 'vitoee', 'vitoed'], ''],
    ['Angular momentum', ['xs:M', 'xs:mbudget', 'ews', 'sp'], 'torque'],
    ['Eddy momentum flux', ['uva', 'upvp', 'uvs', 'upwp'], 'eddies waves'],
    ['Eddy heat flux', ['vta', 'vptp', 'vts', 'wptp'], 'eddies waves'],
    ['Eddy moisture and energy flux', ['vqa', 'vpqp', 'vqs', 'wpqp', 'vhp'], 'eddies waves'],
    ['Baroclinic eddies and the energy cycle', ['eady', 'dls', 'trms', 'xs:epflux', 'xs:lorenz'], 'baroclinic instability'],
    ['Jets and storm tracks', ['eke', 'stz', 'stv', 'stvt', 'zrms'], 'blocking'],
    ['Planetary waves and the stratosphere', ['psi', 'ske', 'vo', 'avo', 'ks', 'pv'], 'rossby stationary wave teleconnection polar vortex'],
    ['Tropics and the water cycle', ['tp', 'chi', 'd', 'evap', 'pme', 'ivt', 'viwvn', 'viwve', 'viwvd', 'xs:qbudget'], 'ITCZ monsoon walker ENSO hydrological'],
];
