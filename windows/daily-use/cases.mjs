// SPDX-License-Identifier: MPL-2.0
import {accountCases} from './cases/accounts.mjs';
import {browsingCases} from './cases/browsing.mjs';
import {deviceCases} from './cases/devices.mjs';
import {fileCases} from './cases/files.mjs';

export const cases = [...browsingCases, ...fileCases, ...deviceCases, ...accountCases];
