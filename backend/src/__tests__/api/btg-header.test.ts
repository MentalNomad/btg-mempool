import config from '../../config';
import bitcoinApi from '../../api/bitcoin/bitcoin-api-factory';
import routes from '../../api/bitcoin/bitcoin.routes';

describe('BTG search header lookup', () => {
  const original = config.MEMPOOL.BTG;
  const hash = '0' + 'a'.repeat(63);

  afterEach(() => {
    config.MEMPOOL.BTG = original;
    jest.restoreAllMocks();
  });

  test.each([
    { btg: true, error: -5, status: 404 },
    { btg: true, error: 'ETIMEDOUT', status: 500 },
    { btg: true, error: -28, status: 500 },
    { btg: false, error: -5, status: 500 },
  ])('BTG=$btg maps Core error $error to $status', async ({ btg, error, status }) => {
    config.MEMPOOL.BTG = btg;
    jest.spyOn(bitcoinApi, '$getBlockHeader').mockRejectedValue({ code: error });
    const req = { params: { hash }, accepts: () => true };
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    await (routes as any).getBlockHeader(req, res);
    expect(bitcoinApi.$getBlockHeader).toHaveBeenCalledWith(hash);
    expect(res.status).toHaveBeenCalledWith(status);
    if (status === 404) expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});
