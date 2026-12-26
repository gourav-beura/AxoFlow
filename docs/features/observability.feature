Feature: Watching the platform

  @R50 @R51
  Scenario: A form fill crashes
    Given the worker fails while filling a form
    When the error is reported
    Then it holds the job ID, stage and error code
    And it holds no answers, profile text, screenshots or tokens

  @R50
  Scenario: Reporting is not set up
    Given no GlitchTip address is configured
    When an error happens
    Then it is only logged locally

  @R50
  Scenario: A dashboard request fails on the server
    Given GlitchTip is set up
    When a request to a job's page answers 500
    Then GlitchTip gets the method, the status and the route's pattern
    And it gets no job number, search text or email

  @R50
  Scenario: A script fails in the browser
    Given a signed-in person and GlitchTip set up
    When a script throws an error
    Then GlitchTip gets its kind, the page name and the script's file, line and position
    And it gets no error message and no address

  @R50
  Scenario: The same error happens again
    Given an error was reported less than 10 minutes ago
    When it happens again
    Then it is not sent again

  @R50
  Scenario: A page is opened
    Given a signed-in person and Umami set up
    When they open a page of the dashboard
    Then Umami counts one view under one of the names Home, Jobs, Job, Profile or Other
    And typing and filtering send nothing

  @R50
  Scenario: A reporting service is down
    Given GlitchTip does not answer
    When an error happens
    Then the dashboard answers as usual
    And the backend logs one line that holds no address or key
