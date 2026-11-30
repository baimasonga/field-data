import { RouterLinkStub } from '@vue/test-utils';

import testData from '../../data';
import { load } from '../../util/http';
import { mockLogin } from '../../util/session';

const DAY = 86400000;
const form = (options) => ({
  projectId: 1,
  xmlFormId: 'f',
  name: 'Household',
  state: 'open',
  publishedAt: new Date(Date.now() - 30 * DAY).toISOString(),
  submissions: 0,
  reviewStates: { received: 0, hasIssues: 0, edited: 0 },
  lastSubmission: new Date().toISOString(),
  ...options
});

const items = (app) => app.findAll('#fd-home-summary .fd-attention-item');

describe('HomeSummary', () => {
  beforeEach(mockLogin);

  it('says so when nothing needs attention', async () => {
    testData.extendedProjects.createPast(1, { name: 'Water', formList: [form({ submissions: 3 })] });
    const app = await load('/', { root: false });
    items(app).length.should.equal(0);
    app.get('#fd-home-summary .fd-attention-empty').text().should.startWith('Nothing needs you');
  });

  it('lists forms with issues first, worst first, linking to filtered submissions', async () => {
    testData.extendedProjects.createPast(1, {
      name: 'Water',
      formList: [
        form({ xmlFormId: 'a', name: 'Water · module 1', submissions: 9, reviewStates: { received: 0, hasIssues: 2, edited: 0 } }),
        form({ xmlFormId: 'b', name: 'Boreholes', submissions: 9, reviewStates: { received: 0, hasIssues: 7, edited: 0 } })
      ]
    });
    const app = await load('/', { root: false });
    const rows = items(app);
    rows.length.should.equal(2);
    rows[0].get('.fd-attention-what').text().should.equal('7 submissions marked as having issues');
    rows[0].get('.fd-attention-where').text().should.equal('Water · Boreholes');
    // A form title that already starts with the project name is not repeated.
    rows[1].get('.fd-attention-where').text().should.equal('Water · module 1');
    rows[0].getComponent(RouterLinkStub).props().to.should.eql({
      path: '/projects/1/forms/b/submissions',
      query: { reviewState: "'hasIssues'" }
    });
    // Only the most urgent item gets the primary button.
    rows[0].get('a').classes().should.include('btn-primary');
    rows[1].get('a').classes().should.include('btn-default');
  });

  it('counts unreviewed submissions, quiet forms and unpublished drafts', async () => {
    testData.extendedProjects.createPast(1, {
      name: 'Water',
      formList: [
        form({ xmlFormId: 'a', submissions: 4, reviewStates: { received: 4, hasIssues: 0, edited: 0 } }),
        form({ xmlFormId: 'q', name: 'Old', submissions: 1, lastSubmission: new Date(Date.now() - 10 * DAY).toISOString() }),
        form({ xmlFormId: 'd', name: 'Draft', publishedAt: null, submissions: 0, lastSubmission: null })
      ]
    });
    const app = await load('/', { root: false });
    items(app).map(row => row.get('.fd-attention-what').text()).should.eql([
      '4 submissions waiting for a first review',
      'No submissions for 10 days',
      '1 form draft not yet published'
    ]);
    items(app)[2].getComponent(RouterLinkStub).props().to.should.equal('/projects/1/forms/d/draft');
    // The submission list filters unreviewed submissions as null.
    items(app)[0].getComponent(RouterLinkStub).props().to.query.should.eql({ reviewState: 'null' });
  });

  it('still lists review work on a form whose collection is closed', async () => {
    testData.extendedProjects.createPast(1, {
      name: 'Water',
      formList: [form({ state: 'closed', submissions: 5, reviewStates: { received: 0, hasIssues: 5, edited: 0 } })]
    });
    const app = await load('/', { root: false });
    items(app).map(row => row.get('.fd-attention-what').text()).should.eql([
      '5 submissions marked as having issues'
    ]);
  });
});
