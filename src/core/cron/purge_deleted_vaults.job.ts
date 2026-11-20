import AppConfig from '../../config/AppConfig';
import * as VaultsService from '../../modules/vaults/vaults.service';
import * as logger from '../utils/logger';



/**
 * Starts the purge of the deleted vaults whose retention delay is over, for every user: right away, then at each
 * interval. Without it, the deleted vaults of a user who never comes back would be kept forever, while the privacy
 * policy promises their erasure once the retention delay is over.
 * The timer does not keep the process alive. Several instances of the API can run the job: purging twice is harmless.
 * @returns The timer of the job
 */
export function startPurgeDeletedVaultsJob(): NodeJS.Timeout {
    void purgeDeletedVaults();

    const timer = setInterval(() => { void purgeDeletedVaults(); }, AppConfig.vault_purge_interval);
    timer.unref();

    return timer;
}

/**
 * Purges the deleted vaults whose retention delay is over, once. A failure is logged and the next run tries again:
 * the job never stops the API.
 */
export async function purgeDeletedVaults(): Promise<void> {
    try {
        const purgedVaultsCount = await VaultsService.purgeExpiredVaultsOfAllUsers();
        if (purgedVaultsCount > 0) logger.info(`Purged ${purgedVaultsCount} deleted vault(s) whose retention delay is over`);
    } catch (error) {
        logger.error("Failed to purge the deleted vaults:", error);
    }
}
