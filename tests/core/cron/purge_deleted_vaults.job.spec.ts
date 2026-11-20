import AppConfig from '../../../src/config/AppConfig';
import { purgeDeletedVaults, startPurgeDeletedVaultsJob } from '../../../src/core/cron/purge_deleted_vaults.job';
import * as logger from '../../../src/core/utils/logger';
import * as VaultsService from '../../../src/modules/vaults/vaults.service';



/* Only the scheduling is tested: the purge itself is the one of the service, replaced by a mock */
jest.mock('../../../src/modules/vaults/vaults.service', () => ({
    purgeExpiredVaultsOfAllUsers: jest.fn(),
}));

const purgeExpiredVaultsOfAllUsersMock = VaultsService.purgeExpiredVaultsOfAllUsers as jest.Mock;



/**
 * Purge of the deleted vaults job tests: the deleted vaults of a user who never comes back are purged all the same.
 */
describe('Purge of the deleted vaults job tests', () => {
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });


    it('Purges the deleted vaults of every user right away, then at each interval', () => {
        jest.useFakeTimers();
        purgeExpiredVaultsOfAllUsersMock.mockResolvedValue(0);

        const timer = startPurgeDeletedVaultsJob();
        expect(purgeExpiredVaultsOfAllUsersMock).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(AppConfig.vault_purge_interval);
        expect(purgeExpiredVaultsOfAllUsersMock).toHaveBeenCalledTimes(2);

        clearInterval(timer);
    });


    it('Logs a failure without throwing it: the next run tries again', async () => {
        const errorLog = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        purgeExpiredVaultsOfAllUsersMock.mockRejectedValue(new Error('Database unavailable'));

        await expect(purgeDeletedVaults()).resolves.toBeUndefined();

        expect(errorLog).toHaveBeenCalled();
    });
});
