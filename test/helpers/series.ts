import { TESTNET_SERIES, blendDeployment, testnet, type BlendSeriesConfig } from '../../src/config';

/** The newest Blend series in the registry; the unit tests treat it as "the" deployment. */
export const blend3 = TESTNET_SERIES.find((s) => s.id === 'testnet-blend-3') as BlendSeriesConfig;

/** The shape the low-level clients take. */
export const blend3Deployment = () => blendDeployment(testnet(), blend3);
