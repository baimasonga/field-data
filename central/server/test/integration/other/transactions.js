const appRoot = require('app-root-path');
const { sql } = require('slonik');
const { testContainerFullTrx } = require(appRoot + '/test/integration/setup');
const { exhaust } = require(appRoot + '/lib/worker/worker');
const { Frame } = require(appRoot + '/lib/model/frame');
const { Form } = require(appRoot + '/lib/model/frames');
const { injector } = require(appRoot + '/lib/model/container');
const { endpointBase } = require(appRoot + '/lib/http/endpoint');
const { noop } = require(appRoot + '/lib/util/util');

describe('transaction integration', () => {
  it('should run all operations within the correct transaction context', () => {
    let queryRun = false;

    // do this in a block with really explicit names to isolate these var refs,
    // just to be completely sure.
    const getContainer = () => {
      const Capybaras = {
        create: () => ({ db }) => {
          db.isTransacting.should.equal(true);
          queryRun = true;
          return Promise.resolve(true);
        }
      };

      return injector({ db: {
        isTransacting: false,
        transaction(cb) { return Promise.resolve(cb({ isTransacting: true })); }
      } }, { Capybaras });
    };

    return endpointBase({ resultWriter: noop })(getContainer())(({ Capybaras }) =>
      Capybaras.create(new Frame({ id: 42 }))
    )({ method: 'POST' }) // eslint-disable-line function-paren-newline
      .then(() => { queryRun.should.equal(true); });
  });
});

// This used to prove that the worker held its lock on a form while it waited
// for Enketo, so a concurrent update had to wait too. Field Data provisions
// native link ids locally, so the publish job makes no outside request and has
// nothing to wait on. What still matters is that the job leaves existing ids
// alone and that a concurrent update goes through.
describe('form publish worker transaction', () => {
  it('should keep existing link ids and not block a concurrent update', testContainerFullTrx(async (container) => {
    const { Audits, Forms, oneFirst } = container;

    const simple = (await Forms.getByProjectAndXmlFormId(1, 'simple', Form.WithoutDef)).get();
    await Audits.log(null, 'form.update.publish', simple);

    await Promise.all([ exhaust(container), Forms.update(simple, { state: 'closed' }) ]);
    global.enketo.callCount.should.equal(0);

    const after = (await Forms.getByProjectAndXmlFormId(1, 'simple', Form.WithoutDef)).get();
    after.enketoId.should.equal(simple.enketoId);
    after.enketoOnceId.should.equal(simple.enketoOnceId);
    (await oneFirst(sql`select state from forms where "projectId"=1 and "xmlFormId"='simple'`))
      .should.equal('closed');
  }));
});
